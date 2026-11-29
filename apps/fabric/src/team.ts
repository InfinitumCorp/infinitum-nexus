/**
 * FABRIC++ team chat: workspaces, channels, direct and group messages, threads,
 * reactions, mentions, pins, saved items, bookmarks, files, canvases, user groups,
 * statuses, presence, do-not-disturb, scheduled messages, reminders, slash
 * commands, unread tracking, activity and search.
 *
 * Each channel has its own AES-256-GCM key, sealed by the server master key.
 * Message bodies, files, canvases and scheduled messages are sealed with the
 * channel key; reminders are sealed with the master key. Plaintext exists only
 * in this process, for a signed-in member who may read it.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { open, randomKey, seal } from "@infinitum/fabric";
import type { FabricIdentity } from "./auth.ts";
import { FabricServiceError } from "./service.ts";
import type { FabricStore, UserRow } from "./store.ts";
import {
  TeamStore,
  type BookmarkRow,
  type ChannelKind,
  type ChannelMemberRow,
  type ChannelRow,
  type FileRow,
  type GroupRow,
  type MemberRow,
  type NotifyLevel,
  type PollRow,
  type ReminderRow,
  type Role,
  type ScheduledRow,
  type SectionRow,
  type TaskRow,
  type TeamMessageRow,
  type WebhookRow,
  type WorkflowEvery,
  type WorkflowRow,
  type WorkspaceRow,
} from "./team-store.ts";

export const TEAM_LIMITS = {
  text: 4000,
  canvas: 50_000,
  fileBytes: 1_000_000,
  groupDm: 8,
  page: 50,
  searchScan: 5000,
  activeWindowMs: 5 * 60_000,
  pollOptions: 10,
  /** Custom emoji: image size and how many one workspace can have. */
  emojiBytes: 128_000,
  emojiPerWorkspace: 500,
  /** Sidebar sections one person can make in a workspace. */
  sections: 30,
  /** Tasks in one channel's list, and the length of a task's title and notes. */
  tasks: 500,
  taskTitle: 300,
  taskNotes: 4_000,
  /** The shortest gap between one person's emoji reactions in a huddle. */
  huddleReactionMs: 300,
  /** Message retention, when an owner turns it on: the shortest and longest allowed, in days. */
  retentionMinDays: 7,
  retentionMaxDays: 3650,
  /** How many recent statuses each person keeps for one-click reuse. */
  recentStatuses: 5,
  /** The composer asks before an @channel, @everyone or @here that would notify more people than this. */
  broadcastConfirmAt: 10,
  /** Notification keywords per person per workspace, and the length of each. */
  keywords: 25,
  keywordLength: 40,
  /** People in one huddle. Media flows peer to peer (a full mesh), so this stays small. */
  huddlePeople: 8,
  /** How long a person may be disconnected before they are taken out of a huddle. */
  huddleGraceMs: 15_000,
  webhooks: 100,
  workflowsPerChannel: 20,
  pollOption: 120,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const HANDLE = /^[a-z0-9][a-z0-9._-]{0,30}$/;
const MENTION = /(^|[^\w@])@([a-z0-9][a-z0-9._-]{0,62})/gi;
/** True when the text notifies a whole channel: @channel, @everyone or @here. */
export function broadcasts(text: string): boolean {
  for (const m of text.matchAll(MENTION)) if (["channel", "everyone", "here"].includes(m[2]!.toLowerCase().replace(/[._-]+$/, ""))) return true;
  return false;
}
const SPECIAL = new Set(["channel", "here", "everyone"]);

const fail = (status: number, message: string) => new FabricServiceError(status, message);

export interface TeamEvent {
  type: string;
  workspaceId: string;
  channelId?: string;
  messageId?: string;
  parentId?: string | null;
  sub?: string;
  mentioned?: string[];
  [key: string]: unknown;
}

export type Publish = (subs: string[], event: TeamEvent) => void;

export interface PersonView {
  sub: string;
  username: string;
  name: string | null;
  displayName: string;
  title: string | null;
  pronouns: string | null;
  /** The person's time zone (from their profile, else their notification schedule), for showing their local time. */
  timeZone: string | null;
  role: Role;
  statusEmoji: string | null;
  statusText: string | null;
  statusUntil: string | null;
  presence: "active" | "away";
  dnd: boolean;
  dndUntil: string | null;
  /** True when the do-not-disturb comes from your notification schedule (outside your working hours). */
  quietHours: boolean;
  deactivated: boolean;
}

export interface WorkspaceView {
  id: string;
  name: string;
  slug: string;
  inviteCode: string;
  role: Role;
  createdAt: string;
  memberCount: number;
  /** Messages are deleted after this many days, or null to keep them. */
  retentionDays: number | null;
  /** Who may use @channel, @everyone and @here in channels: everyone, or only owners and admins. */
  broadcast: "everyone" | "admins";
}

export interface ChannelView {
  id: string;
  workspaceId: string;
  kind: ChannelKind;
  name: string;
  topic: string;
  purpose: string;
  createdBy: string;
  createdAt: string;
  archived: boolean;
  isDefault: boolean;
  memberCount: number;
  member: boolean;
  muted: boolean;
  starred: boolean;
  /** The sidebar section you put this channel in, or null for the default place. */
  sectionId: string | null;
  /** Your desktop notification setting for this channel, or null for the default (everything in conversations, mentions in channels). */
  notify: NotifyLevel | null;
  /** "admins" when only owners, admins and the channel's creator can start new messages. */
  posting: "everyone" | "admins";
  /** With posting limited, whether everyone may still reply in threads. */
  threadReplies: boolean;
  /** Whether you may start a new message here, and reply in threads. */
  canPost: boolean;
  canReply: boolean;
  unread: number;
  mentions: number;
  lastReadAt: string | null;
  lastMessageAt: string | null;
  people?: PersonView[];
  /** A huddle going on in this channel right now. */
  huddle: { people: number; startedAt: string } | null;
}

export interface HuddlePerson { sub: string; username: string; displayName: string; muted: boolean; video: boolean; screen: boolean; hand: boolean; joinedAt: string }
export interface HuddleView { channelId: string; startedAt: string; startedBy: string; people: HuddlePerson[]; iceServers: IceServer[] }
export interface IceServer { urls: string | string[]; username?: string; credential?: string }
interface Huddle { channelId: string; workspaceId: string; startedAt: string; startedBy: string; people: Map<string, { joinedAt: string; muted: boolean; video: boolean; screen: boolean; hand: boolean }> }

export interface ReactionView { emoji: string; count: number; subs: string[]; mine: boolean }
export interface FileView { id: string; name: string; mime: string; size: number; createdAt: string; channelId: string; uploader: string }

export interface MessageView {
  id: string;
  channelId: string;
  workspaceId: string;
  parentId: string | null;
  sender: PersonView;
  text: string;
  kind: "user" | "system";
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  unreadable: boolean;
  replyCount: number;
  lastReplyAt: string | null;
  replyUsers: string[];
  alsoInChannel: boolean;
  reactions: ReactionView[];
  pinned: boolean;
  saved: boolean;
  files: FileView[];
  mentions: string[];
  /** A poll attached to this message; the message text is its question. */
  poll: PollView | null;
  /** The app (webhook or workflow) that posted this on its creator's behalf. */
  app: { id: string; name: string } | null;
  /** A message this one shares. It is shown only to people who can read the original. */
  shared: SharedView | null;
}

export type SharedView =
  | { available: true; id: string; channelId: string; channelName: string | null; channelKind: ChannelKind; sender: PersonView; text: string; createdAt: string; files: FileView[] }
  | { available: false };
export interface SectionView { id: string; name: string; position: number; collapsed: boolean }

export interface PollView {
  options: { text: string; count: number; voters: string[]; mine: boolean }[];
  anonymous: boolean;
  multiple: boolean;
  closed: boolean;
  /** Number of people who voted. */
  voters: number;
}

export interface SendResult {
  message?: MessageView;
  ephemeral?: string;
  channelId?: string;
  notInChannel?: string[];
}

export interface SendInput {
  text: string;
  parentId?: string | null;
  alsoInChannel?: boolean;
  fileIds?: string[];
  /** Minutes east of UTC, for "/remind ... at 15:00". */
  tzOffset?: number;
}

export interface ActivityItem {
  kind: "mention" | "reply" | "reaction" | "reminder";
  at: string;
  actor: PersonView;
  emoji?: string;
  message: MessageView;
}

export class TeamService {
  private readonly users: FabricStore;
  readonly store: TeamStore;
  private readonly masterKey: Buffer;
  private readonly publish: Publish;
  private readonly clock: () => Date;
  private readonly keys = new Map<string, Buffer>();
  private readonly lastSeen = new Map<string, number>();
  private readonly connected = new Map<string, number>();
  private readonly huddles = new Map<string, Huddle>();
  /** When each person last sent a huddle reaction, by channel and sub, to keep them from flooding a call. */
  private readonly huddleReactedAt = new Map<string, number>();
  private readonly iceServers: IceServer[];
  private lastStamp = 0;

  constructor(users: FabricStore, masterKey: Buffer, options: { publish?: Publish; clock?: () => Date; iceServers?: IceServer[] } = {}) {
    this.iceServers = options.iceServers ?? [];
    this.users = users;
    this.store = new TeamStore(users.database);
    this.masterKey = masterKey;
    this.publish = options.publish ?? (() => {});
    this.clock = options.clock ?? (() => new Date());
  }

  // ---------- presence ----------

  seen(sub: string): void {
    this.lastSeen.set(sub, this.clock().getTime());
  }

  setConnected(sub: string, delta: 1 | -1): void {
    const before = this.connected.get(sub) ?? 0;
    const n = Math.max(0, before + delta);
    if (n === 0) this.connected.delete(sub);
    else this.connected.set(sub, n);
    this.seen(sub);
    if ((before === 0) !== (n === 0)) {
      for (const workspaceId of this.workspaceIds(sub)) this.publish(this.workspaceSubs(workspaceId), { type: "presence", workspaceId, sub });
    }
    // A closed tab cannot say goodbye: take its person out of any huddle unless they reconnect soon.
    if (n === 0 && [...this.huddles.values()].some((h) => h.people.has(sub))) {
      const timer = setTimeout(() => { if (!this.connected.get(sub)) this.leaveAllHuddles(sub); }, TEAM_LIMITS.huddleGraceMs);
      timer.unref?.();
    }
  }

  // ---------- workspaces ----------

  createWorkspace(me: FabricIdentity, name: string): WorkspaceView {
    const clean = label(name, "workspace name", 60);
    const now = this.stamp();
    const id = randomUUID();
    this.store.tx(() => {
      this.store.insert("team_workspaces", { id, name: clean, slug: this.uniqueSlug(clean), inviteCode: inviteCode(), createdBy: me.sub, createdAt: now });
      this.store.insert("team_members", { workspaceId: id, sub: me.sub, role: "owner", joinedAt: now, away: 0 });
      for (const [channel, purpose] of [["general", "Announcements and work for the whole workspace."], ["random", "Everything else."]] as const) {
        const row = this.newChannel(id, "public", channel, me.sub, now, { purpose, isDefault: 1 });
        this.addChannelMember(row.id, me.sub, now);
      }
    });
    return this.workspaceView(me, this.workspace(id));
  }

  listWorkspaces(me: FabricIdentity): WorkspaceView[] {
    return this.store.all<WorkspaceRow>(
      `SELECT w.* FROM team_workspaces w JOIN team_members m ON m.workspace_id = w.id
       WHERE m.sub = ? AND m.deactivated_at IS NULL ORDER BY w.created_at`, me.sub,
    ).map((w) => this.workspaceView(me, w));
  }

  getWorkspace(me: FabricIdentity, workspaceId: string): WorkspaceView {
    this.member(me, workspaceId);
    return this.workspaceView(me, this.workspace(workspaceId));
  }

  joinWorkspace(me: FabricIdentity, code: string): WorkspaceView {
    const trimmed = String(code ?? "").trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(trimmed)) throw fail(404, "invite not found");
    const ws = this.store.one<WorkspaceRow>("SELECT * FROM team_workspaces WHERE invite_code = ?", trimmed);
    if (!ws) throw fail(404, "invite not found");
    const existing = this.store.one<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? AND sub = ?", ws.id, me.sub);
    if (existing && !existing.deactivatedAt) return this.workspaceView(me, ws);
    if (existing?.deactivatedAt) throw fail(403, "your account was removed from this workspace");
    const now = this.stamp();
    const defaults = this.store.all<ChannelRow>("SELECT * FROM team_channels WHERE workspace_id = ? AND is_default = 1 AND archived_at IS NULL", ws.id);
    this.store.tx(() => {
      this.store.insert("team_members", { workspaceId: ws.id, sub: me.sub, role: "member", joinedAt: now, away: 0 });
      for (const ch of defaults) {
        this.addChannelMember(ch.id, me.sub, now);
        this.system(ch, me.sub, `joined #${ch.name}`);
      }
    });
    this.publish(this.workspaceSubs(ws.id), { type: "members", workspaceId: ws.id, sub: me.sub });
    for (const ch of defaults) this.welcome(ch, me.sub);
    return this.workspaceView(me, ws);
  }

  updateWorkspace(me: FabricIdentity, workspaceId: string, input: { name?: unknown; rotateInvite?: unknown }): WorkspaceView {
    this.admin(me, workspaceId);
    if (input.name !== undefined) this.store.run("UPDATE team_workspaces SET name = ? WHERE id = ?", label(input.name, "workspace name", 60), workspaceId);
    if (input.rotateInvite === true) this.store.run("UPDATE team_workspaces SET invite_code = ? WHERE id = ?", inviteCode(), workspaceId);
    this.publish(this.workspaceSubs(workspaceId), { type: "workspace", workspaceId });
    return this.workspaceView(me, this.workspace(workspaceId));
  }

  people(me: FabricIdentity, workspaceId: string, query = ""): PersonView[] {
    this.member(me, workspaceId);
    const q = query.trim().toLowerCase();
    return this.store.all<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? ORDER BY joined_at", workspaceId)
      .map((m) => this.personFromMember(m))
      .filter((p) => !q || p.username.includes(q) || p.displayName.toLowerCase().includes(q) || (p.name ?? "").toLowerCase().includes(q))
      .sort((a, b) => Number(a.deactivated) - Number(b.deactivated) || a.displayName.localeCompare(b.displayName));
  }

  updateProfile(me: FabricIdentity, workspaceId: string, input: { displayName?: unknown; title?: unknown; pronouns?: unknown; timeZone?: unknown }): PersonView {
    this.member(me, workspaceId);
    if (input.pronouns !== undefined) this.store.run("UPDATE team_members SET pronouns = ? WHERE workspace_id = ? AND sub = ?", optional(input.pronouns, "pronouns", 30), workspaceId, me.sub);
    if (input.timeZone !== undefined) this.store.run("UPDATE team_members SET time_zone = ? WHERE workspace_id = ? AND sub = ?", validZone(input.timeZone), workspaceId, me.sub);
    if (input.displayName !== undefined) this.store.run("UPDATE team_members SET display_name = ? WHERE workspace_id = ? AND sub = ?", optional(input.displayName, "display name", 80), workspaceId, me.sub);
    if (input.title !== undefined) this.store.run("UPDATE team_members SET title = ? WHERE workspace_id = ? AND sub = ?", optional(input.title, "title", 100), workspaceId, me.sub);
    this.publish(this.workspaceSubs(workspaceId), { type: "members", workspaceId, sub: me.sub });
    return this.person(workspaceId, me.sub);
  }

  /** Your last few statuses, newest first. */
  recentStatuses(me: FabricIdentity, workspaceId: string): { emoji: string | null; text: string | null }[] {
    const raw = this.member(me, workspaceId).recentStatuses;
    if (!raw) return [];
    try {
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list)) return [];
      return list
        .filter((s): s is { emoji: string | null; text: string | null } => !!s && typeof s === "object")
        .map((s) => ({ emoji: typeof s.emoji === "string" ? s.emoji : null, text: typeof s.text === "string" ? s.text : null }))
        .filter((s) => s.emoji || s.text)
        .slice(0, TEAM_LIMITS.recentStatuses);
    } catch {
      return [];
    }
  }

  forgetRecentStatuses(me: FabricIdentity, workspaceId: string): void {
    this.member(me, workspaceId);
    this.store.run("UPDATE team_members SET recent_statuses = NULL WHERE workspace_id = ? AND sub = ?", workspaceId, me.sub);
  }

  setStatus(me: FabricIdentity, workspaceId: string, input: { emoji?: unknown; text?: unknown; until?: unknown }): PersonView {
    this.member(me, workspaceId);
    const emoji = input.emoji === null || input.emoji === "" || input.emoji === undefined ? null : emojiOf(input.emoji);
    const text = optional(input.text ?? null, "status", 100);
    const until = input.until === null || input.until === undefined || input.until === "" ? null : this.future(input.until, "until");
    this.store.run("UPDATE team_members SET status_emoji = ?, status_text = ?, status_until = ? WHERE workspace_id = ? AND sub = ?", emoji, text, emoji || text ? until : null, workspaceId, me.sub);
    if (emoji || text) {
      // Remember it, newest first, so it's one click to set again. Only you see this list.
      const recent = [{ emoji, text }, ...this.recentStatuses(me, workspaceId).filter((s) => s.emoji !== emoji || s.text !== text)].slice(0, TEAM_LIMITS.recentStatuses);
      this.store.run("UPDATE team_members SET recent_statuses = ? WHERE workspace_id = ? AND sub = ?", JSON.stringify(recent), workspaceId, me.sub);
    }
    this.publish(this.workspaceSubs(workspaceId), { type: "members", workspaceId, sub: me.sub });
    return this.person(workspaceId, me.sub);
  }

  setPresence(me: FabricIdentity, workspaceId: string, input: { away?: unknown; dndUntil?: unknown }): PersonView {
    this.member(me, workspaceId);
    if (input.away !== undefined) this.store.run("UPDATE team_members SET away = ? WHERE workspace_id = ? AND sub = ?", input.away === true ? 1 : 0, workspaceId, me.sub);
    if (input.dndUntil !== undefined) {
      const until = input.dndUntil === null || input.dndUntil === "" ? null : this.future(input.dndUntil, "dndUntil");
      this.store.run("UPDATE team_members SET dnd_until = ? WHERE workspace_id = ? AND sub = ?", until, workspaceId, me.sub);
    }
    this.publish(this.workspaceSubs(workspaceId), { type: "members", workspaceId, sub: me.sub });
    return this.person(workspaceId, me.sub);
  }

  /** Your notification schedule in this workspace, or null for any time. */
  notifySchedule(me: FabricIdentity, workspaceId: string): NotifySchedule | null {
    return parseSchedule(this.member(me, workspaceId).notifySchedule);
  }

  /**
   * Set when you get notifications: on these days, between these times, in your time zone. Outside it you
   * are in do-not-disturb, which others see, as with a pause. Null turns the schedule off.
   */
  setNotifySchedule(me: FabricIdentity, workspaceId: string, input: unknown): NotifySchedule | null {
    this.member(me, workspaceId);
    const schedule = input === null ? null : validSchedule(input);
    this.store.run("UPDATE team_members SET notify_schedule = ? WHERE workspace_id = ? AND sub = ?", schedule ? JSON.stringify(schedule) : null, workspaceId, me.sub);
    this.publish(this.workspaceSubs(workspaceId), { type: "members", workspaceId, sub: me.sub });
    return schedule;
  }

  setRole(me: FabricIdentity, workspaceId: string, username: string, role: unknown): PersonView {
    const mine = this.member(me, workspaceId);
    if (mine.role !== "owner") throw fail(403, "only an owner can change roles");
    if (role !== "admin" && role !== "member" && role !== "guest" && role !== "owner") throw fail(400, "role is invalid");
    const target = this.memberByUsername(workspaceId, username);
    if (target.sub === me.sub && role !== "owner" && this.store.count("SELECT COUNT(*) FROM team_members WHERE workspace_id = ? AND role = 'owner' AND deactivated_at IS NULL", workspaceId) < 2) {
      throw fail(400, "a workspace needs at least one owner");
    }
    this.store.run("UPDATE team_members SET role = ? WHERE workspace_id = ? AND sub = ?", role, workspaceId, target.sub);
    this.publish(this.workspaceSubs(workspaceId), { type: "members", workspaceId, sub: target.sub });
    return this.person(workspaceId, target.sub);
  }

  removeMember(me: FabricIdentity, workspaceId: string, username: string): void {
    this.admin(me, workspaceId);
    const target = this.memberByUsername(workspaceId, username);
    if (target.role === "owner") throw fail(403, "an owner cannot be removed");
    const now = this.stamp();
    this.store.tx(() => {
      this.store.run("UPDATE team_members SET deactivated_at = ? WHERE workspace_id = ? AND sub = ?", now, workspaceId, target.sub);
      this.store.run(
        `DELETE FROM team_channel_members WHERE sub = ? AND channel_id IN
         (SELECT id FROM team_channels WHERE workspace_id = ? AND kind IN ('public','private'))`, target.sub, workspaceId,
      );
    });
    this.publish(this.workspaceSubs(workspaceId), { type: "members", workspaceId, sub: target.sub });
  }

  // ---------- channels ----------

  /** Channels and conversations the caller belongs to, with unread and mention counts. */
  sidebar(me: FabricIdentity, workspaceId: string): { workspace: WorkspaceView; me: PersonView; channels: ChannelView[]; direct: ChannelView[]; scheduled: number; reminders: number; saved: number; emoji: string[]; sections: SectionView[]; tasks: number; keywords: string[]; drafts: number } {
    this.member(me, workspaceId);
    this.seen(me.sub);
    const rows = this.store.all<ChannelRow>(
      `SELECT c.* FROM team_channels c JOIN team_channel_members cm ON cm.channel_id = c.id
       WHERE c.workspace_id = ? AND cm.sub = ? ORDER BY c.name, c.created_at`, workspaceId, me.sub,
    );
    const views = rows.map((c) => this.channelView(me, c));
    return {
      workspace: this.workspaceView(me, this.workspace(workspaceId)),
      me: this.person(workspaceId, me.sub),
      channels: views.filter((c) => (c.kind === "public" || c.kind === "private") && !c.archived),
      direct: views.filter((c) => c.kind === "dm" || c.kind === "group").sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt)),
      scheduled: this.store.count("SELECT COUNT(*) FROM team_scheduled s JOIN team_channels c ON c.id = s.channel_id WHERE s.sender = ? AND c.workspace_id = ?", me.sub, workspaceId),
      reminders: this.store.count("SELECT COUNT(*) FROM team_reminders WHERE sub = ? AND workspace_id = ? AND done = 0", me.sub, workspaceId),
      saved: this.store.count("SELECT COUNT(*) FROM team_saved s JOIN team_messages m ON m.id = s.message_id JOIN team_channels c ON c.id = m.channel_id WHERE s.sub = ? AND s.done = 0 AND c.workspace_id = ?", me.sub, workspaceId),
      emoji: this.store.all<{ name: string }>("SELECT name FROM team_emoji WHERE workspace_id = ? ORDER BY name", workspaceId).map((e) => e.name),
      sections: this.sections(me, workspaceId),
      tasks: this.myTasks(me, workspaceId).length,
      keywords: this.keywords(me, workspaceId),
      drafts: this.store.count(
        `SELECT COUNT(*) FROM team_drafts d JOIN team_channels c ON c.id = d.channel_id
         JOIN team_channel_members cm ON cm.channel_id = d.channel_id AND cm.sub = d.sub WHERE d.sub = ? AND c.workspace_id = ?`, me.sub, workspaceId),
    };
  }

  // ---------- drafts ----------
  //
  // An unsent message in a channel, kept on the server so it follows you to your other devices.
  // Only you can see your drafts. They are sealed with the channel's key, like messages.

  drafts(me: FabricIdentity, workspaceId: string): DraftView[] {
    this.member(me, workspaceId);
    return this.store.all<DraftRow>(
      `SELECT d.* FROM team_drafts d JOIN team_channels c ON c.id = d.channel_id
       JOIN team_channel_members cm ON cm.channel_id = d.channel_id AND cm.sub = d.sub
       WHERE d.sub = ? AND c.workspace_id = ? ORDER BY d.updated_at DESC`, me.sub, workspaceId,
    ).flatMap((d) => {
      const channel = this.store.one<ChannelRow>("SELECT * FROM team_channels WHERE id = ?", d.channelId)!;
      try {
        return [{ channel: this.channelView(me, channel), text: open(d.ciphertext, this.key(channel), draftAad(channel.id, me.sub)), updatedAt: d.updatedAt }];
      } catch {
        return [];
      }
    });
  }

  /** Save your draft for a channel. Empty text deletes it. */
  saveDraft(me: FabricIdentity, channelId: string, input: { text?: unknown }): DraftView | null {
    const { channel } = this.readable(me, channelId);
    if (!this.channelMember(channelId, me.sub)) throw fail(403, "join the channel first");
    if (input.text !== undefined && typeof input.text !== "string") throw fail(400, "text must be text");
    const text = typeof input.text === "string" ? input.text : "";
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    if (!text.trim()) {
      if (this.clearDraft(channel, me.sub)) this.publish([me.sub], { type: "drafts", workspaceId: channel.workspaceId, channelId });
      return null;
    }
    const updatedAt = this.stamp();
    const ciphertext = seal(text, this.key(channel), draftAad(channel.id, me.sub));
    this.store.run(
      `INSERT INTO team_drafts (sub, channel_id, ciphertext, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (sub, channel_id) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
      me.sub, channelId, ciphertext, updatedAt,
    );
    this.publish([me.sub], { type: "drafts", workspaceId: channel.workspaceId, channelId });
    return { channel: this.channelView(me, channel), text, updatedAt };
  }

  private clearDraft(channel: ChannelRow, sub: string): boolean {
    return this.store.run("DELETE FROM team_drafts WHERE sub = ? AND channel_id = ?", sub, channel.id) > 0;
  }

  // ---------- sidebar sections ----------
  //
  // Sections are personal: each person groups their own channels and conversations. Nobody else sees them.

  sections(me: FabricIdentity, workspaceId: string): SectionView[] {
    this.member(me, workspaceId);
    return this.store.all<SectionRow>("SELECT * FROM team_sections WHERE workspace_id = ? AND sub = ? ORDER BY position, created_at", workspaceId, me.sub)
      .map((s) => ({ id: s.id, name: s.name, position: s.position, collapsed: !!s.collapsed }));
  }

  createSection(me: FabricIdentity, workspaceId: string, input: { name?: unknown }): SectionView {
    this.member(me, workspaceId);
    const name = label(input.name, "name", 60);
    const count = this.store.count("SELECT COUNT(*) FROM team_sections WHERE workspace_id = ? AND sub = ?", workspaceId, me.sub);
    if (count >= TEAM_LIMITS.sections) throw fail(400, `you can have up to ${TEAM_LIMITS.sections} sections`);
    const position = (this.store.one<{ p: number | null }>("SELECT MAX(position) AS p FROM team_sections WHERE workspace_id = ? AND sub = ?", workspaceId, me.sub)?.p ?? -1) + 1;
    const row: SectionRow = { id: randomUUID(), workspaceId, sub: me.sub, name, position, collapsed: 0, createdAt: this.stamp() };
    this.store.insert("team_sections", row);
    this.publish([me.sub], { type: "sections", workspaceId });
    return { id: row.id, name, position, collapsed: false };
  }

  /** Rename, collapse or move a section. `position` moves it to that place in your list. */
  updateSection(me: FabricIdentity, sectionId: string, input: { name?: unknown; collapsed?: unknown; position?: unknown }): SectionView[] {
    const row = this.section(me, sectionId);
    this.store.tx(() => {
      if (input.name !== undefined) this.store.run("UPDATE team_sections SET name = ? WHERE id = ?", label(input.name, "name", 60), row.id);
      if (typeof input.collapsed === "boolean") this.store.run("UPDATE team_sections SET collapsed = ? WHERE id = ?", input.collapsed ? 1 : 0, row.id);
      if (typeof input.position === "number" && Number.isInteger(input.position)) {
        const ids = this.store.all<{ id: string }>("SELECT id FROM team_sections WHERE workspace_id = ? AND sub = ? ORDER BY position, created_at", row.workspaceId, me.sub).map((s) => s.id).filter((id) => id !== row.id);
        ids.splice(Math.max(0, Math.min(ids.length, input.position)), 0, row.id);
        ids.forEach((id, i) => this.store.run("UPDATE team_sections SET position = ? WHERE id = ?", i, id));
      }
    });
    this.publish([me.sub], { type: "sections", workspaceId: row.workspaceId });
    return this.sections(me, row.workspaceId);
  }

  /** Delete a section. Its channels go back to their default place. */
  deleteSection(me: FabricIdentity, sectionId: string): void {
    const row = this.section(me, sectionId);
    this.store.tx(() => {
      this.store.run("UPDATE team_channel_members SET section_id = NULL WHERE sub = ? AND section_id = ?", me.sub, row.id);
      this.store.run("DELETE FROM team_sections WHERE id = ?", row.id);
    });
    this.publish([me.sub], { type: "sections", workspaceId: row.workspaceId });
  }

  private section(me: FabricIdentity, sectionId: string): SectionRow {
    const row = this.store.one<SectionRow>("SELECT * FROM team_sections WHERE id = ?", uuid(sectionId));
    if (!row || row.sub !== me.sub) throw fail(404, "not found");
    this.member(me, row.workspaceId);
    return row;
  }

  // ---------- notification keywords ----------
  //
  // Words that should notify you even without an @mention. They are private: sealed at rest, sent only to
  // you, and matched by your own browser against messages it already receives, so nobody else learns them.

  keywords(me: FabricIdentity, workspaceId: string): string[] {
    const row = this.member(me, workspaceId) as MemberRow & { sealedKeywords?: string | null };
    if (!row.sealedKeywords) return [];
    try {
      return JSON.parse(open(row.sealedKeywords, this.masterKey, keywordsAad(workspaceId, me.sub))) as string[];
    } catch {
      return [];
    }
  }

  setKeywords(me: FabricIdentity, workspaceId: string, input: unknown): string[] {
    this.member(me, workspaceId);
    const list = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,\n]+/) : null;
    if (!list) throw fail(400, "keywords must be a list");
    const words = [...new Set(list.map((k) => (typeof k === "string" ? k.trim().toLowerCase() : "")).filter(Boolean))];
    if (words.length > TEAM_LIMITS.keywords) throw fail(400, `you can have up to ${TEAM_LIMITS.keywords} keywords`);
    if (words.some((w) => w.length > TEAM_LIMITS.keywordLength)) throw fail(400, `keywords can be up to ${TEAM_LIMITS.keywordLength} characters`);
    this.store.run(
      "UPDATE team_members SET sealed_keywords = ? WHERE workspace_id = ? AND sub = ?",
      words.length ? seal(JSON.stringify(words), this.masterKey, keywordsAad(workspaceId, me.sub)) : null, workspaceId, me.sub,
    );
    this.publish([me.sub], { type: "keywords", workspaceId });
    return words;
  }

  browseChannels(me: FabricIdentity, workspaceId: string, query = "", archived = false): ChannelView[] {
    const mine = this.member(me, workspaceId);
    const q = query.trim().toLowerCase();
    return this.store.all<ChannelRow>(
      `SELECT * FROM team_channels WHERE workspace_id = ? AND kind IN ('public','private') ORDER BY name`, workspaceId,
    )
      .filter((c) => (archived ? c.archivedAt : !c.archivedAt))
      .filter((c) => (c.kind === "public" && mine.role !== "guest") || this.channelMember(c.id, me.sub))
      .filter((c) => !q || (c.name ?? "").includes(q) || c.topic.toLowerCase().includes(q) || c.purpose.toLowerCase().includes(q))
      .map((c) => this.channelView(me, c));
  }

  createChannel(me: FabricIdentity, workspaceId: string, input: { name?: unknown; private?: unknown; topic?: unknown; purpose?: unknown; members?: unknown }): ChannelView {
    const mine = this.member(me, workspaceId);
    if (mine.role === "guest") throw fail(403, "guests cannot create channels");
    const name = channelName(input.name);
    if (this.store.one("SELECT id FROM team_channels WHERE workspace_id = ? AND name = ?", workspaceId, name)) throw fail(409, "that channel name is taken");
    const invitees = this.membersByUsernames(workspaceId, usernames(input.members));
    const now = this.stamp();
    const row = this.store.tx(() => {
      const ch = this.newChannel(workspaceId, input.private === true ? "private" : "public", name, me.sub, now, {
        topic: optional(input.topic ?? "", "topic", 250) ?? "",
        purpose: optional(input.purpose ?? "", "purpose", 250) ?? "",
      });
      this.addChannelMember(ch.id, me.sub, now);
      for (const m of invitees) this.addChannelMember(ch.id, m.sub, now);
      return ch;
    });
    this.system(row, me.sub, `created #${name}`);
    this.publish(this.channelSubs(row.id), { type: "channel", workspaceId, channelId: row.id });
    return this.channelView(me, row, true);
  }

  getChannel(me: FabricIdentity, channelId: string): ChannelView & { bookmarks: BookmarkRow[]; pins: number; canvas: boolean; openTasks: number; myRole: Role } {
    const { channel, ws } = this.readable(me, channelId);
    return {
      ...this.channelView(me, channel, true),
      bookmarks: this.store.all<BookmarkRow>("SELECT * FROM team_bookmarks WHERE channel_id = ? ORDER BY created_at", channelId),
      pins: this.store.count("SELECT COUNT(*) FROM team_pins WHERE channel_id = ?", channelId),
      canvas: !!this.store.one("SELECT channel_id FROM team_canvases WHERE channel_id = ?", channelId),
      openTasks: this.store.count("SELECT COUNT(*) FROM team_tasks WHERE channel_id = ? AND done = 0", channelId),
      myRole: ws.role,
    };
  }

  updateChannel(me: FabricIdentity, channelId: string, input: { name?: unknown; topic?: unknown; purpose?: unknown; posting?: unknown; threadReplies?: unknown; private?: unknown }): ChannelView {
    const { channel, ws } = this.writable(me, channelId);
    let wasPublic = false;
    if (input.private !== undefined) {
      if (typeof input.private !== "boolean") throw fail(400, "private must be true or false");
      if (channel.kind === "dm" || channel.kind === "group") throw fail(400, "conversations are already private");
      if (input.private && channel.kind === "public") {
        // One way only, as making a private channel public would show its history to everyone.
        if (!isAdmin(ws.role)) throw fail(403, "only workspace admins can make a channel private");
        if (channel.isDefault) throw fail(400, "default channels must stay public");
        this.store.run("UPDATE team_channels SET kind = 'private' WHERE id = ?", channelId);
        this.system(channel, me.sub, "made this channel private. Only its members can see it and its history now");
        wasPublic = true;
      } else if (!input.private && channel.kind === "private") {
        throw fail(400, "private channels can't be made public");
      }
    }
    if (input.posting !== undefined || input.threadReplies !== undefined) {
      if (channel.kind === "dm" || channel.kind === "group") throw fail(400, "conversations do not have posting settings");
      if (!isAdmin(ws.role) && channel.createdBy !== me.sub) throw fail(403, "only the channel creator or an admin can change who can post");
      const posting = input.posting === undefined ? (channel.posting === "admins" ? "admins" : "everyone") : input.posting;
      if (posting !== "everyone" && posting !== "admins") throw fail(400, "posting must be everyone or admins");
      const replies = typeof input.threadReplies === "boolean" ? input.threadReplies : channel.threadReplies !== 0;
      const was = channel.posting === "admins" ? (channel.threadReplies !== 0 ? "admins+replies" : "admins") : "everyone";
      const now = posting === "admins" ? (replies ? "admins+replies" : "admins") : "everyone";
      this.store.run("UPDATE team_channels SET posting = ?, thread_replies = ? WHERE id = ?", posting === "admins" ? "admins" : null, replies ? 1 : 0, channelId);
      if (was !== now) {
        this.system(channel, me.sub, now === "everyone" ? "let everyone post in this channel"
          : now === "admins" ? "limited posting in this channel to admins and the channel creator"
          : "limited posting in this channel to admins and the channel creator; everyone can still reply in threads");
      }
    }
    if (input.name !== undefined) {
      if (channel.kind === "dm" || channel.kind === "group") throw fail(400, "conversations do not have names");
      if (!isAdmin(ws.role) && channel.createdBy !== me.sub) throw fail(403, "only the channel creator or an admin can rename it");
      const name = channelName(input.name);
      if (name !== channel.name) {
        if (this.store.one("SELECT id FROM team_channels WHERE workspace_id = ? AND name = ?", channel.workspaceId, name)) throw fail(409, "that channel name is taken");
        this.store.run("UPDATE team_channels SET name = ? WHERE id = ?", name, channelId);
        this.system(channel, me.sub, `renamed the channel from #${channel.name} to #${name}`);
      }
    }
    for (const key of ["topic", "purpose"] as const) {
      if (input[key] === undefined) continue;
      const value = optional(input[key], key, 250) ?? "";
      if (value === channel[key]) continue;
      this.store.run(`UPDATE team_channels SET ${key} = ? WHERE id = ?`, value, channelId);
      this.system(channel, me.sub, value ? `set the channel ${key}: ${value}` : `cleared the channel ${key}`);
    }
    // Everyone could see it until now, so tell everyone it has gone; members are told as usual.
    this.publish(wasPublic ? this.workspaceSubs(channel.workspaceId) : this.channelSubs(channelId), { type: "channel", workspaceId: channel.workspaceId, channelId });
    return this.channelView(me, this.channel(channelId), true);
  }

  /**
   * Activity in a channel over the last 7, 30 or 90 days: counts only, never message content.
   * For workspace admins and the channel's creator, who must be members.
   */
  insights(me: FabricIdentity, channelId: string, daysInput: unknown = 30): ChannelInsights {
    const { channel, ws } = this.readable(me, channelId);
    if (channel.kind === "dm" || channel.kind === "group") throw fail(400, "conversations do not have insights");
    if (!this.channelMember(channelId, me.sub)) throw fail(403, "join the channel first");
    if (!isAdmin(ws.role) && channel.createdBy !== me.sub) throw fail(403, "only the channel creator or an admin can see insights");
    const days = Number(daysInput);
    if (days !== 7 && days !== 30 && days !== 90) throw fail(400, "days must be 7, 30 or 90");
    const end = new Date(this.stamp());
    const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - (days - 1)));
    const from = start.toISOString();
    const where = "channel_id = ? AND kind = 'user' AND deleted_at IS NULL AND created_at >= ?";
    const byDay = new Map(this.store.all<{ day: string; n: number }>(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM team_messages WHERE ${where} GROUP BY day`, channelId, from,
    ).map((r) => [r.day, r.n]));
    const perDay = Array.from({ length: days }, (_, i) => {
      const date = new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      return { date, messages: byDay.get(date) ?? 0 };
    });
    const posters = this.store.all<{ sender: string; n: number }>(
      `SELECT sender, COUNT(*) AS n FROM team_messages WHERE ${where} AND app_id IS NULL GROUP BY sender ORDER BY n DESC, sender LIMIT 1000`, channelId, from,
    );
    return {
      channelId, days, from, to: end.toISOString(),
      messages: perDay.reduce((sum, d) => sum + d.messages, 0),
      replies: this.store.count(`SELECT COUNT(*) FROM team_messages WHERE ${where} AND parent_id IS NOT NULL`, channelId, from),
      fromApps: this.store.count(`SELECT COUNT(*) FROM team_messages WHERE ${where} AND app_id IS NOT NULL`, channelId, from),
      activePeople: posters.length,
      members: this.channelSubs(channelId).length,
      joined: this.store.count("SELECT COUNT(*) FROM team_channel_members WHERE channel_id = ? AND joined_at >= ?", channelId, from),
      perDay,
      topPeople: posters.slice(0, 5).map((p) => ({ person: this.person(channel.workspaceId, p.sender), messages: p.n })),
    };
  }

  archiveChannel(me: FabricIdentity, channelId: string, archived: boolean): ChannelView {
    const { channel, ws } = this.readable(me, channelId);
    if (channel.kind === "dm" || channel.kind === "group") throw fail(400, "conversations cannot be archived");
    if (!isAdmin(ws.role) && channel.createdBy !== me.sub) throw fail(403, "only the channel creator or an admin can archive it");
    if (channel.isDefault && archived) throw fail(400, "a default channel cannot be archived");
    if (!archived && channel.archivedAt) this.store.run("UPDATE team_channels SET archived_at = NULL WHERE id = ?", channelId);
    if (archived && !channel.archivedAt) {
      this.system(channel, me.sub, "archived this channel");
      this.store.run("UPDATE team_channels SET archived_at = ? WHERE id = ?", this.stamp(), channelId);
    }
    if (!archived && channel.archivedAt) this.system(this.channel(channelId), me.sub, "unarchived this channel");
    this.publish(this.channelSubs(channelId), { type: "channel", workspaceId: channel.workspaceId, channelId });
    return this.channelView(me, this.channel(channelId));
  }

  joinChannel(me: FabricIdentity, channelId: string): ChannelView {
    const { channel, ws } = this.readable(me, channelId);
    if (channel.archivedAt) throw fail(400, "this channel is archived");
    if (!this.channelMember(channelId, me.sub)) {
      if (channel.kind !== "public" || ws.role === "guest") throw fail(403, "ask a member to invite you");
      this.addChannelMember(channelId, me.sub, this.stamp());
      this.system(channel, me.sub, `joined #${channel.name}`);
      this.publish(this.channelSubs(channelId), { type: "channel", workspaceId: channel.workspaceId, channelId });
      this.welcome(channel, me.sub);
    }
    return this.channelView(me, channel, true);
  }

  leaveChannel(me: FabricIdentity, channelId: string): void {
    const { channel } = this.readable(me, channelId);
    if (channel.kind === "dm") throw fail(400, "you cannot leave a direct message");
    if (channel.isDefault) throw fail(400, "everyone stays in a default channel");
    if (!this.channelMember(channelId, me.sub)) return;
    this.system(channel, me.sub, channel.kind === "group" ? "left the conversation" : `left #${channel.name}`);
    this.store.run("DELETE FROM team_channel_members WHERE channel_id = ? AND sub = ?", channelId, me.sub);
    this.publish([...this.channelSubs(channelId), me.sub], { type: "channel", workspaceId: channel.workspaceId, channelId });
  }

  invite(me: FabricIdentity, channelId: string, names: unknown): ChannelView {
    const { channel } = this.writable(me, channelId);
    if (channel.kind === "dm") throw fail(400, "start a group conversation to add people");
    const people = this.membersByUsernames(channel.workspaceId, usernames(names));
    if (people.length === 0) throw fail(400, "name at least one person");
    if (channel.kind === "group" && this.store.count("SELECT COUNT(*) FROM team_channel_members WHERE channel_id = ?", channelId) + people.length > TEAM_LIMITS.groupDm + 1) {
      throw fail(400, `a group conversation holds up to ${TEAM_LIMITS.groupDm + 1} people; make a private channel instead`);
    }
    const now = this.stamp();
    const added = people.filter((p) => !this.channelMember(channelId, p.sub));
    for (const p of added) this.addChannelMember(channelId, p.sub, now);
    if (added.length) this.system(channel, me.sub, `added ${added.map((p) => `@${this.username(p.sub)}`).join(", ")}`);
    this.publish(this.channelSubs(channelId), { type: "channel", workspaceId: channel.workspaceId, channelId });
    for (const p of added) this.welcome(channel, p.sub);
    return this.channelView(me, channel, true);
  }

  kick(me: FabricIdentity, channelId: string, username: string): void {
    const { channel, ws } = this.writable(me, channelId);
    if (channel.kind === "dm" || channel.kind === "group") throw fail(400, "people leave conversations themselves");
    if (channel.isDefault) throw fail(400, "everyone stays in a default channel");
    if (!isAdmin(ws.role) && channel.createdBy !== me.sub) throw fail(403, "only the channel creator or an admin can remove people");
    const target = this.memberByUsername(channel.workspaceId, username);
    if (!this.channelMember(channelId, target.sub)) return;
    this.store.run("DELETE FROM team_channel_members WHERE channel_id = ? AND sub = ?", channelId, target.sub);
    this.system(channel, me.sub, `removed @${this.username(target.sub)}`);
    this.publish([...this.channelSubs(channelId), target.sub], { type: "channel", workspaceId: channel.workspaceId, channelId });
  }

  setChannelPrefs(me: FabricIdentity, channelId: string, input: { muted?: unknown; starred?: unknown; sectionId?: unknown; notify?: unknown }): ChannelView {
    const { channel } = this.readable(me, channelId);
    if (!this.channelMember(channelId, me.sub)) throw fail(403, "join the channel first");
    if (input.sectionId !== undefined) {
      const sectionId = input.sectionId === null || input.sectionId === "" ? null : this.section(me, String(input.sectionId)).id;
      if (sectionId && this.store.one<SectionRow>("SELECT * FROM team_sections WHERE id = ?", sectionId)!.workspaceId !== channel.workspaceId) throw fail(404, "not found");
      this.store.run("UPDATE team_channel_members SET section_id = ? WHERE channel_id = ? AND sub = ?", sectionId, channelId, me.sub);
      this.publish([me.sub], { type: "sections", workspaceId: channel.workspaceId });
    }
    if (input.notify !== undefined) {
      const level = input.notify === null || input.notify === "" || input.notify === "default" ? null : input.notify;
      if (level !== null && level !== "all" && level !== "mentions" && level !== "nothing") throw fail(400, "notify must be all, mentions, nothing or default");
      this.store.run("UPDATE team_channel_members SET notify = ? WHERE channel_id = ? AND sub = ?", level, channelId, me.sub);
    }
    if (input.muted !== undefined) this.store.run("UPDATE team_channel_members SET muted = ? WHERE channel_id = ? AND sub = ?", input.muted === true ? 1 : 0, channelId, me.sub);
    if (input.starred !== undefined) this.store.run("UPDATE team_channel_members SET starred = ? WHERE channel_id = ? AND sub = ?", input.starred === true ? 1 : 0, channelId, me.sub);
    return this.channelView(me, channel);
  }

  /** Mark read up to now, or mark unread from a message onward. */
  markRead(me: FabricIdentity, channelId: string, unreadFrom?: string): ChannelView {
    const { channel } = this.readable(me, channelId);
    if (!this.channelMember(channelId, me.sub)) return this.channelView(me, channel);
    let at = this.stamp();
    if (unreadFrom) {
      const msg = this.message(unreadFrom);
      if (msg.channelId !== channelId) throw fail(404, "not found");
      at = new Date(Date.parse(msg.createdAt) - 1).toISOString();
    }
    this.store.run("UPDATE team_channel_members SET last_read_at = ? WHERE channel_id = ? AND sub = ?", at, channelId, me.sub);
    this.publish([me.sub], { type: "read", workspaceId: channel.workspaceId, channelId });
    return this.channelView(me, channel);
  }

  channelPeople(me: FabricIdentity, channelId: string): PersonView[] {
    const { channel } = this.readable(me, channelId);
    return this.channelSubs(channelId).map((sub) => this.person(channel.workspaceId, sub)).sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  /** Open (or find) a direct message: nobody else = notes to self, one person = DM, 2–8 = group. */
  openConversation(me: FabricIdentity, workspaceId: string, names: unknown): ChannelView {
    this.member(me, workspaceId);
    const others = this.membersByUsernames(workspaceId, usernames(names)).filter((m) => m.sub !== me.sub);
    if (others.length > TEAM_LIMITS.groupDm) throw fail(400, `a group conversation holds up to ${TEAM_LIMITS.groupDm + 1} people; make a private channel instead`);
    const subs = [me.sub, ...others.map((o) => o.sub)].sort();
    const dmKey = subs.join(",");
    const existing = this.store.one<ChannelRow>("SELECT * FROM team_channels WHERE workspace_id = ? AND dm_key = ?", workspaceId, dmKey);
    if (existing) return this.channelView(me, existing, true);
    const now = this.stamp();
    const row = this.store.tx(() => {
      const ch = this.newChannel(workspaceId, others.length > 1 ? "group" : "dm", null, me.sub, now, { dmKey });
      for (const sub of subs) this.addChannelMember(ch.id, sub, now);
      return ch;
    });
    this.publish(subs, { type: "channel", workspaceId, channelId: row.id });
    return this.channelView(me, row, true);
  }

  // ---------- messages ----------

  send(me: FabricIdentity, channelId: string, input: SendInput): SendResult {
    const text = typeof input.text === "string" ? input.text : "";
    const fileIds = Array.isArray(input.fileIds) ? input.fileIds.filter((f): f is string => typeof f === "string") : [];
    if (text.trim().startsWith("/") && !input.parentId && fileIds.length === 0) return this.command(me, channelId, text.trim(), input.tzOffset ?? 0);
    if (text.trim() === "" && fileIds.length === 0) throw fail(400, "text is required");
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    const { channel } = this.writable(me, channelId);
    let parent: TeamMessageRow | null = null;
    if (input.parentId) {
      parent = this.message(input.parentId);
      if (parent.channelId !== channelId) throw fail(404, "not found");
      if (parent.parentId) parent = this.message(parent.parentId);
      if (parent.deletedAt && parent.replyCount === 0) throw fail(404, "not found");
    }
    const id = randomUUID();
    const files = fileIds.map((f) => {
      const row = this.store.one<FileRow>("SELECT * FROM team_files WHERE id = ?", f);
      if (!row || row.channelId !== channelId || row.uploader !== me.sub || row.messageId) throw fail(400, "file is not available");
      return row;
    });
    const result = this.insertMessage(channel, me.sub, text, { id, parent, alsoInChannel: !!(parent && input.alsoInChannel), fileIds: files.map((f) => f.id) });
    // Sending in the channel uses up its draft.
    if (!parent && this.clearDraft(channel, me.sub)) this.publish([me.sub], { type: "drafts", workspaceId: channel.workspaceId, channelId });
    return { message: this.view(me, result.row), notInChannel: result.notInChannel };
  }

  /**
   * Share (forward) a message into another channel or conversation, with an optional comment.
   * The shared message is a live link: edits show, deletion removes it, and people who cannot
   * read the original channel see only that it was shared from somewhere they cannot see.
   */
  share(me: FabricIdentity, messageId: string, input: { channelId?: unknown; text?: unknown }): SendResult {
    let original = this.message(messageId);
    const { channel: from } = this.readable(me, original.channelId);
    if (original.deletedAt || original.kind === "system") throw fail(400, "this message can't be shared");
    if (original.sharedId) {
      // Share the original, not a share of it.
      try {
        const inner = this.message(original.sharedId);
        if (this.canRead(me, inner.channelId) && !inner.deletedAt) original = inner;
      } catch {
        // The inner message is gone; share the outer one.
      }
    }
    const target = typeof input.channelId === "string" ? input.channelId : "";
    const { channel } = this.writable(me, target);
    if (channel.workspaceId !== from.workspaceId) throw fail(400, "messages can be shared only within a workspace");
    const text = typeof input.text === "string" ? input.text : "";
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    const result = this.insertMessage(channel, me.sub, text, { id: randomUUID(), parent: null, alsoInChannel: false, fileIds: [], sharedId: original.id });
    return { message: this.view(me, result.row), notInChannel: result.notInChannel, channelId: channel.id };
  }

  /**
   * Jump to a date: the first message in the channel at or after `at`. With none that late, the latest message
   * before it, so a jump past the end lands on the newest. Null for an empty channel.
   */
  messageAt(me: FabricIdentity, channelId: string, at: unknown): { messageId: string | null; exact: boolean } {
    this.readable(me, channelId);
    const time = isoOf(at, "at");
    const visible = "channel_id = ? AND (parent_id IS NULL OR also_in_channel = 1) AND (deleted_at IS NULL OR reply_count > 0)";
    const next = this.store.one<{ id: string }>(`SELECT id FROM team_messages WHERE ${visible} AND created_at >= ? ORDER BY created_at ASC LIMIT 1`, channelId, time);
    if (next) return { messageId: next.id, exact: true };
    const last = this.store.one<{ id: string }>(`SELECT id FROM team_messages WHERE ${visible} ORDER BY created_at DESC LIMIT 1`, channelId);
    return { messageId: last?.id ?? null, exact: false };
  }

  list(me: FabricIdentity, channelId: string, opts: { before?: string; after?: string; around?: string; limit?: number } = {}): { messages: MessageView[]; hasMore: boolean; hasNewer: boolean } {
    this.readable(me, channelId);
    const limit = Math.min(Math.max(Math.floor(opts.limit ?? TEAM_LIMITS.page), 1), 200);
    const visible = "channel_id = ? AND (parent_id IS NULL OR also_in_channel = 1) AND (deleted_at IS NULL OR reply_count > 0)";
    let rows: TeamMessageRow[];
    let hasMore = false;
    let hasNewer = false;
    if (opts.around) {
      const pivot = this.message(opts.around);
      const anchor = pivot.parentId ? this.message(pivot.parentId) : pivot;
      if (anchor.channelId !== channelId) throw fail(404, "not found");
      const half = Math.floor(limit / 2);
      const older = this.store.all<TeamMessageRow>(`SELECT * FROM team_messages WHERE ${visible} AND created_at < ? ORDER BY created_at DESC LIMIT ?`, channelId, anchor.createdAt, half + 1);
      const newer = this.store.all<TeamMessageRow>(`SELECT * FROM team_messages WHERE ${visible} AND created_at >= ? ORDER BY created_at ASC LIMIT ?`, channelId, anchor.createdAt, half + 1);
      hasMore = older.length > half;
      hasNewer = newer.length > half;
      rows = [...older.slice(0, half).reverse(), ...newer.slice(0, half)];
    } else if (opts.after) {
      const after = isoOf(opts.after, "after");
      rows = this.store.all<TeamMessageRow>(`SELECT * FROM team_messages WHERE ${visible} AND created_at > ? ORDER BY created_at ASC LIMIT ?`, channelId, after, limit + 1);
      hasNewer = rows.length > limit;
      rows = rows.slice(0, limit);
    } else {
      const before = opts.before ? isoOf(opts.before, "before") : "9999";
      rows = this.store.all<TeamMessageRow>(`SELECT * FROM team_messages WHERE ${visible} AND created_at < ? ORDER BY created_at DESC LIMIT ?`, channelId, before, limit + 1);
      hasMore = rows.length > limit;
      rows = rows.slice(0, limit).reverse();
    }
    return { messages: rows.map((r) => this.view(me, r)), hasMore, hasNewer };
  }

  thread(me: FabricIdentity, messageId: string): { parent: MessageView; replies: MessageView[]; channel: ChannelView; following: boolean } {
    let parent = this.message(messageId);
    if (parent.parentId) parent = this.message(parent.parentId);
    const { channel } = this.readable(me, parent.channelId);
    const replies = this.store.all<TeamMessageRow>("SELECT * FROM team_messages WHERE parent_id = ? AND deleted_at IS NULL ORDER BY created_at", parent.id);
    return {
      parent: this.view(me, parent), replies: replies.map((r) => this.view(me, r)), channel: this.channelView(me, channel),
      following: this.threadFollowers(parent).has(me.sub),
    };
  }

  // ---------- following threads ----------
  //
  // You follow a thread you started, replied to or were mentioned in, and get told about new replies.
  // You can follow any other thread you can read, or unfollow one, which wins over all of that.

  setFollow(me: FabricIdentity, messageId: string, following: unknown): { following: boolean } {
    if (typeof following !== "boolean") throw fail(400, "following must be true or false");
    let parent = this.message(messageId);
    if (parent.parentId) parent = this.message(parent.parentId);
    this.readable(me, parent.channelId);
    if (parent.deletedAt && parent.replyCount === 0) throw fail(404, "not found");
    this.store.run(
      `INSERT INTO team_thread_follows (sub, parent_id, following, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (sub, parent_id) DO UPDATE SET following = excluded.following, updated_at = excluded.updated_at`,
      me.sub, parent.id, following ? 1 : 0, this.stamp(),
    );
    return { following };
  }

  /** Who follows a thread: its starter, repliers and people mentioned in it, plus explicit follows, minus unfollows. */
  private threadFollowers(parent: TeamMessageRow): Set<string> {
    const subs = new Set<string>([parent.sender]);
    for (const r of this.store.all<{ sub: string }>(
      `SELECT sender AS sub FROM team_messages WHERE parent_id = ? AND kind = 'user'
       UNION SELECT x.sub FROM team_mentions x JOIN team_messages m ON m.id = x.message_id WHERE m.id = ? OR m.parent_id = ?
       UNION SELECT sub FROM team_thread_follows WHERE parent_id = ? AND following = 1`, parent.id, parent.id, parent.id, parent.id,
    )) subs.add(r.sub);
    for (const r of this.store.all<{ sub: string }>("SELECT sub FROM team_thread_follows WHERE parent_id = ? AND following = 0", parent.id)) subs.delete(r.sub);
    return subs;
  }

  getMessage(me: FabricIdentity, messageId: string): MessageView {
    const row = this.message(messageId);
    this.readable(me, row.channelId);
    return this.view(me, row);
  }

  edit(me: FabricIdentity, messageId: string, text: unknown): MessageView {
    const row = this.message(messageId);
    const { channel } = this.writable(me, row.channelId);
    if (row.sender !== me.sub || row.kind !== "user") throw fail(403, "you can only edit your own messages");
    if (row.deletedAt) throw fail(404, "not found");
    if (typeof text !== "string" || text.trim() === "") throw fail(400, "text is required");
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    this.checkBroadcast(channel, me.sub, text);
    const now = this.stamp();
    this.store.tx(() => {
      this.store.run("UPDATE team_messages SET ciphertext = ?, edited_at = ? WHERE id = ?", seal(text, this.key(channel), messageAad(channel.id, row.id)), now, row.id);
      this.store.run("DELETE FROM team_mentions WHERE message_id = ?", row.id);
      this.recordMentions(channel, me.sub, row.id, text, row.createdAt);
    });
    this.publish(this.channelSubs(channel.id), { type: "message_changed", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId });
    return this.view(me, this.message(row.id));
  }

  remove(me: FabricIdentity, messageId: string): void {
    const row = this.message(messageId);
    const { channel, ws } = this.readable(me, row.channelId);
    if (row.sender !== me.sub && !isAdmin(ws.role)) throw fail(403, "you can only delete your own messages");
    if (row.deletedAt) return;
    const now = this.stamp();
    this.store.tx(() => this.erase(channel, row, now));
    this.publish(this.channelSubs(channel.id), { type: "message_deleted", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId });
  }

  /** Blank a message's text and drop its files, reactions, pins, saves and mentions. Run inside a transaction. */
  private erase(channel: ChannelRow, row: TeamMessageRow, now: string): void {
    this.store.run("UPDATE team_messages SET ciphertext = ?, deleted_at = ? WHERE id = ?", seal("", this.key(channel), messageAad(channel.id, row.id)), now, row.id);
    for (const table of ["team_mentions", "team_reactions", "team_pins", "team_saved"]) this.store.run(`DELETE FROM ${table} WHERE message_id = ?`, row.id);
    this.store.run("DELETE FROM team_files WHERE message_id = ?", row.id);
    if (row.parentId) {
      this.store.run(
        `UPDATE team_messages SET reply_count = (SELECT COUNT(*) FROM team_messages WHERE parent_id = ? AND deleted_at IS NULL),
         last_reply_at = (SELECT MAX(created_at) FROM team_messages WHERE parent_id = ? AND deleted_at IS NULL) WHERE id = ?`,
        row.parentId, row.parentId, row.parentId,
      );
    }
  }

  // ---------- message retention ----------
  //
  // An owner can have messages deleted once they are older than a set number of days. Off (keep everything)
  // unless an owner turns it on. Deleted messages are erased as if their senders had deleted them: the text,
  // files, reactions, pins and saves are gone. Canvases, lists and bookmarks are not affected.

  setRetention(me: FabricIdentity, workspaceId: string, input: unknown): WorkspaceView {
    const mine = this.member(me, workspaceId);
    if (mine.role !== "owner") throw fail(403, "only an owner can change message retention");
    const days = input === null || input === undefined || input === "" ? null : Number(input);
    if (days !== null && (!Number.isInteger(days) || days < TEAM_LIMITS.retentionMinDays || days > TEAM_LIMITS.retentionMaxDays)) {
      throw fail(400, `retention must be between ${TEAM_LIMITS.retentionMinDays} and ${TEAM_LIMITS.retentionMaxDays} days, or off`);
    }
    const ws = this.workspace(workspaceId);
    if ((ws.retentionDays ?? null) !== days) {
      this.store.run("UPDATE team_workspaces SET retention_days = ? WHERE id = ?", days, workspaceId);
      // Everyone should know their history will go, so say it where everyone is.
      const general = this.store.one<ChannelRow>("SELECT * FROM team_channels WHERE workspace_id = ? AND is_default = 1 AND archived_at IS NULL ORDER BY created_at LIMIT 1", workspaceId);
      if (general) this.system(general, me.sub, days === null ? "turned off message retention: messages are kept until people delete them"
        : `set message retention: messages in every channel and conversation are deleted after ${days} days`);
      this.publish(this.workspaceSubs(workspaceId), { type: "workspace", workspaceId });
    }
    return this.workspaceView(me, this.workspace(workspaceId));
  }

  /** Owners and admins choose who may notify a whole channel with @channel, @everyone or @here. */
  setBroadcast(me: FabricIdentity, workspaceId: string, input: unknown): WorkspaceView {
    const mine = this.member(me, workspaceId);
    if (!isAdmin(mine.role)) throw fail(403, "only workspace owners and admins can change who can notify everyone");
    if (input !== "everyone" && input !== "admins") throw fail(400, "broadcast must be everyone or admins");
    const ws = this.workspace(workspaceId);
    if ((ws.broadcast === "admins" ? "admins" : "everyone") !== input) {
      this.store.run("UPDATE team_workspaces SET broadcast = ? WHERE id = ?", input === "admins" ? "admins" : null, workspaceId);
      this.publish(this.workspaceSubs(workspaceId), { type: "workspace", workspaceId });
    }
    return this.workspaceView(me, this.workspace(workspaceId));
  }

  /** Refuse @channel, @everyone and @here from someone the workspace doesn't allow to use them. */
  private checkBroadcast(channel: ChannelRow, sender: string, text: string): void {
    if (channel.kind !== "public" && channel.kind !== "private") return;
    if (!broadcasts(text)) return;
    if (this.workspace(channel.workspaceId).broadcast !== "admins") return;
    const role = this.store.one<{ role: Role }>("SELECT role FROM team_members WHERE workspace_id = ? AND sub = ?", channel.workspaceId, sender)?.role;
    if (role && isAdmin(role)) return;
    throw fail(403, "only workspace owners and admins can use @channel, @everyone and @here here");
  }

  /** Erase up to `limit` messages that are past their workspace's retention. Returns how many. */
  sweepRetention(limit = 500): number {
    let erased = 0;
    for (const ws of this.store.all<WorkspaceRow>("SELECT * FROM team_workspaces WHERE retention_days IS NOT NULL")) {
      if (erased >= limit) break;
      const cutoff = new Date(this.clock().getTime() - ws.retentionDays! * 86_400_000).toISOString();
      const rows = this.store.all<TeamMessageRow>(
        `SELECT m.* FROM team_messages m JOIN team_channels c ON c.id = m.channel_id
         WHERE c.workspace_id = ? AND m.deleted_at IS NULL AND m.created_at < ? ORDER BY m.created_at LIMIT ?`, ws.id, cutoff, limit - erased,
      );
      if (!rows.length) continue;
      const now = this.stamp();
      const touched = new Map<string, ChannelRow>();
      this.store.tx(() => {
        for (const row of rows) {
          const channel = touched.get(row.channelId) ?? this.channel(row.channelId);
          touched.set(channel.id, channel);
          this.erase(channel, row, now);
        }
      });
      erased += rows.length;
      for (const channel of touched.values()) this.publish(this.channelSubs(channel.id), { type: "channel", workspaceId: ws.id, channelId: channel.id });
    }
    return erased;
  }

  react(me: FabricIdentity, messageId: string, emoji: unknown, on?: boolean): ReactionView[] {
    const row = this.message(messageId);
    const { channel } = this.writable(me, row.channelId);
    if (row.deletedAt) throw fail(404, "not found");
    const e = emojiOf(emoji);
    const has = !!this.store.one("SELECT emoji FROM team_reactions WHERE message_id = ? AND sub = ? AND emoji = ?", row.id, me.sub, e);
    const want = on ?? !has;
    if (want && !has) {
      if (this.store.count("SELECT COUNT(DISTINCT emoji) FROM team_reactions WHERE message_id = ?", row.id) >= 50) throw fail(400, "too many different reactions");
      this.store.insert("team_reactions", { messageId: row.id, sub: me.sub, emoji: e, createdAt: this.stamp() });
    }
    if (!want && has) this.store.run("DELETE FROM team_reactions WHERE message_id = ? AND sub = ? AND emoji = ?", row.id, me.sub, e);
    this.publish(this.channelSubs(channel.id), { type: "reaction", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId, sub: me.sub, emoji: e });
    return this.reactions(me, row.id);
  }

  pin(me: FabricIdentity, messageId: string, pinned: boolean): MessageView {
    const row = this.message(messageId);
    const { channel } = this.writable(me, row.channelId);
    if (row.deletedAt) throw fail(404, "not found");
    if (pinned) {
      if (this.store.count("SELECT COUNT(*) FROM team_pins WHERE channel_id = ?", channel.id) >= 100) throw fail(400, "a channel can pin up to 100 messages");
      if (!this.store.one("SELECT message_id FROM team_pins WHERE channel_id = ? AND message_id = ?", channel.id, row.id)) {
        this.store.insert("team_pins", { channelId: channel.id, messageId: row.id, pinnedBy: me.sub, pinnedAt: this.stamp() });
        this.system(channel, me.sub, "pinned a message to this channel");
      }
    } else {
      this.store.run("DELETE FROM team_pins WHERE channel_id = ? AND message_id = ?", channel.id, row.id);
    }
    this.publish(this.channelSubs(channel.id), { type: "message_changed", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId });
    return this.view(me, row);
  }

  pins(me: FabricIdentity, channelId: string): MessageView[] {
    this.readable(me, channelId);
    return this.store.all<TeamMessageRow>(
      "SELECT m.* FROM team_pins p JOIN team_messages m ON m.id = p.message_id WHERE p.channel_id = ? ORDER BY p.pinned_at DESC", channelId,
    ).map((r) => this.view(me, r));
  }

  /** Save for later, optionally with a reminder time. */
  save(me: FabricIdentity, messageId: string, input: { saved?: unknown; remindAt?: unknown; done?: unknown }): MessageView {
    const row = this.message(messageId);
    this.readable(me, row.channelId);
    if (input.saved === false) {
      this.store.run("DELETE FROM team_saved WHERE sub = ? AND message_id = ?", me.sub, row.id);
      return this.view(me, row);
    }
    if (row.deletedAt) throw fail(404, "not found");
    const remindAt = input.remindAt === undefined || input.remindAt === null || input.remindAt === "" ? null : this.future(input.remindAt, "remindAt");
    if (!this.store.one("SELECT message_id FROM team_saved WHERE sub = ? AND message_id = ?", me.sub, row.id)) {
      this.store.insert("team_saved", { sub: me.sub, messageId: row.id, savedAt: this.stamp(), remindAt, done: 0 });
    } else {
      if (input.remindAt !== undefined) this.store.run("UPDATE team_saved SET remind_at = ? WHERE sub = ? AND message_id = ?", remindAt, me.sub, row.id);
      if (input.done !== undefined) this.store.run("UPDATE team_saved SET done = ? WHERE sub = ? AND message_id = ?", input.done === true ? 1 : 0, me.sub, row.id);
    }
    return this.view(me, row);
  }

  saved(me: FabricIdentity, workspaceId: string, done = false): { messageId: string; savedAt: string; remindAt: string | null; done: boolean; message: MessageView }[] {
    this.member(me, workspaceId);
    return this.store.all<{ messageId: string; savedAt: string; remindAt: string | null; done: number }>(
      `SELECT s.* FROM team_saved s JOIN team_messages m ON m.id = s.message_id JOIN team_channels c ON c.id = m.channel_id
       WHERE s.sub = ? AND c.workspace_id = ? AND s.done = ? ORDER BY s.saved_at DESC LIMIT 200`, me.sub, workspaceId, done ? 1 : 0,
    ).filter((s) => this.canRead(me, this.message(s.messageId).channelId))
      .map((s) => ({ messageId: s.messageId, savedAt: s.savedAt, remindAt: s.remindAt, done: !!s.done, message: this.view(me, this.message(s.messageId)) }));
  }

  addBookmark(me: FabricIdentity, channelId: string, input: { title?: unknown; url?: unknown }): BookmarkRow {
    const { channel } = this.writable(me, channelId);
    const url = httpUrl(input.url);
    const title = optional(input.title, "title", 120) || new URL(url).hostname;
    if (this.store.count("SELECT COUNT(*) FROM team_bookmarks WHERE channel_id = ?", channelId) >= 50) throw fail(400, "a channel can hold up to 50 bookmarks");
    const row: BookmarkRow = { id: randomUUID(), channelId, title, url, createdBy: me.sub, createdAt: this.stamp() };
    this.store.insert("team_bookmarks", row);
    this.publish(this.channelSubs(channelId), { type: "channel", workspaceId: channel.workspaceId, channelId });
    return row;
  }

  removeBookmark(me: FabricIdentity, bookmarkId: string): void {
    const row = this.store.one<BookmarkRow>("SELECT * FROM team_bookmarks WHERE id = ?", uuid(bookmarkId));
    if (!row) throw fail(404, "not found");
    const { channel } = this.writable(me, row.channelId);
    this.store.run("DELETE FROM team_bookmarks WHERE id = ?", row.id);
    this.publish(this.channelSubs(row.channelId), { type: "channel", workspaceId: channel.workspaceId, channelId: row.channelId });
  }

  // ---------- files ----------

  upload(me: FabricIdentity, channelId: string, input: { name?: unknown; mime?: unknown; data?: unknown }): FileView {
    const { channel } = this.writable(me, channelId);
    const name = fileName(input.name);
    const mime = typeof input.mime === "string" && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mime) && input.mime.length <= 100 ? input.mime.toLowerCase() : "application/octet-stream";
    if (typeof input.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw fail(400, "data must be base64");
    const bytes = Buffer.from(input.data, "base64");
    if (bytes.length === 0) throw fail(400, "the file is empty");
    if (bytes.length > TEAM_LIMITS.fileBytes) throw fail(413, "files can be up to 1 MB");
    const id = randomUUID();
    const row: FileRow = {
      id, channelId, messageId: null, uploader: me.sub, name, mime, size: bytes.length,
      ciphertext: seal(bytes.toString("base64"), this.key(channel), fileAad(channelId, id)), createdAt: this.stamp(),
    };
    this.store.insert("team_files", row);
    return fileView(row);
  }

  download(me: FabricIdentity, fileId: string): { name: string; mime: string; data: Buffer } {
    const row = this.store.one<FileRow>("SELECT * FROM team_files WHERE id = ?", uuid(fileId));
    if (!row) throw fail(404, "not found");
    const { channel } = this.readable(me, row.channelId);
    if (!row.messageId && row.uploader !== me.sub) throw fail(404, "not found");
    return { name: row.name, mime: row.mime, data: Buffer.from(open(row.ciphertext, this.key(channel), fileAad(row.channelId, row.id)), "base64") };
  }

  files(me: FabricIdentity, workspaceId: string, channelId?: string): FileView[] {
    this.member(me, workspaceId);
    return this.store.all<FileRow>(
      `SELECT f.* FROM team_files f JOIN team_channels c ON c.id = f.channel_id
       WHERE c.workspace_id = ? AND f.message_id IS NOT NULL ${channelId ? "AND f.channel_id = ?" : ""} ORDER BY f.created_at DESC LIMIT 200`,
      ...(channelId ? [workspaceId, uuid(channelId)] : [workspaceId]),
    ).filter((f) => this.canRead(me, f.channelId)).map(fileView);
  }

  // ---------- canvases ----------

  canvas(me: FabricIdentity, channelId: string): { text: string; updatedBy: PersonView | null; updatedAt: string | null } {
    const { channel } = this.readable(me, channelId);
    const row = this.store.one<{ ciphertext: string; updatedBy: string; updatedAt: string }>("SELECT * FROM team_canvases WHERE channel_id = ?", channelId);
    if (!row) return { text: "", updatedBy: null, updatedAt: null };
    return { text: open(row.ciphertext, this.key(channel), canvasAad(channelId)), updatedBy: this.person(channel.workspaceId, row.updatedBy), updatedAt: row.updatedAt };
  }

  setCanvas(me: FabricIdentity, channelId: string, text: unknown): { text: string; updatedBy: PersonView | null; updatedAt: string | null } {
    const { channel } = this.writable(me, channelId);
    if (typeof text !== "string") throw fail(400, "text is required");
    if (text.length > TEAM_LIMITS.canvas) throw fail(400, "a canvas can be up to 50,000 characters");
    const now = this.stamp();
    this.store.run(
      `INSERT INTO team_canvases (channel_id, ciphertext, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(channel_id) DO UPDATE SET ciphertext = excluded.ciphertext, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      channelId, seal(text, this.key(channel), canvasAad(channelId)), me.sub, now,
    );
    this.publish(this.channelSubs(channelId), { type: "canvas", workspaceId: channel.workspaceId, channelId, sub: me.sub });
    return this.canvas(me, channelId);
  }

  // ---------- task lists ----------
  //
  // Every channel and conversation has a shared list of tasks. Titles and notes are sealed with the
  // channel's key like messages. Anyone who can post in the channel can add, edit, tick off or remove tasks.

  tasks(me: FabricIdentity, channelId: string): TaskView[] {
    const { channel } = this.readable(me, channelId);
    return this.store.all<TaskRow>(
      "SELECT * FROM team_tasks WHERE channel_id = ? ORDER BY done, CASE WHEN done = 1 THEN done_at END DESC, position, created_at LIMIT 1000", channelId,
    ).map((t) => this.taskView(channel, t));
  }

  /** Open tasks assigned to you in channels you can still read, soonest due first. */
  myTasks(me: FabricIdentity, workspaceId: string): TaskView[] {
    this.member(me, workspaceId);
    const rows = this.store.all<TaskRow>(
      `SELECT t.* FROM team_tasks t JOIN team_channels c ON c.id = t.channel_id
       WHERE t.assignee = ? AND t.done = 0 AND c.workspace_id = ? AND c.archived_at IS NULL
       ORDER BY t.due IS NULL, t.due, t.created_at LIMIT 500`, me.sub, workspaceId,
    );
    return rows.filter((t) => this.canRead(me, t.channelId)).map((t) => this.taskView(this.channel(t.channelId), t));
  }

  createTask(me: FabricIdentity, channelId: string, input: { title?: unknown; notes?: unknown; assignee?: unknown; due?: unknown }): TaskView {
    const { channel } = this.writable(me, channelId);
    if (this.store.count("SELECT COUNT(*) FROM team_tasks WHERE channel_id = ?", channelId) >= TEAM_LIMITS.tasks) throw fail(400, `a list holds up to ${TEAM_LIMITS.tasks} tasks; remove finished ones first`);
    const title = label(input.title, "title", TEAM_LIMITS.taskTitle);
    const notes = taskNotes(input.notes);
    const assignee = input.assignee === undefined || input.assignee === null || input.assignee === "" ? null : this.taskAssignee(channel, input.assignee);
    const due = input.due === undefined || input.due === null || input.due === "" ? null : dueDate(input.due);
    const id = randomUUID();
    const now = this.stamp();
    const position = (this.store.one<{ p: number | null }>("SELECT MAX(position) AS p FROM team_tasks WHERE channel_id = ?", channelId)?.p ?? -1) + 1;
    const row: TaskRow = {
      id, channelId, ciphertext: seal(JSON.stringify({ title, notes }), this.key(channel), taskAad(channelId, id)),
      assignee, due, done: 0, position, createdBy: me.sub, createdAt: now, updatedAt: now, doneAt: null, doneBy: null,
    };
    this.store.insert("team_tasks", row);
    this.publishTask(channel, row, me.sub, "added");
    return this.taskView(channel, row);
  }

  updateTask(me: FabricIdentity, taskId: string, input: { title?: unknown; notes?: unknown; assignee?: unknown; due?: unknown; done?: unknown; position?: unknown }): TaskView {
    const row = this.task(taskId);
    const { channel } = this.writable(me, row.channelId);
    const content = this.taskContent(channel, row);
    if (input.title !== undefined) content.title = label(input.title, "title", TEAM_LIMITS.taskTitle);
    if (input.notes !== undefined) content.notes = taskNotes(input.notes);
    const assignee = input.assignee === undefined ? row.assignee : input.assignee === null || input.assignee === "" ? null : this.taskAssignee(channel, input.assignee);
    const due = input.due === undefined ? row.due : input.due === null || input.due === "" ? null : dueDate(input.due);
    const now = this.stamp();
    const done = typeof input.done === "boolean" ? (input.done ? 1 : 0) : row.done;
    this.store.tx(() => {
      this.store.run(
        "UPDATE team_tasks SET ciphertext = ?, assignee = ?, due = ?, done = ?, done_at = ?, done_by = ?, updated_at = ? WHERE id = ?",
        seal(JSON.stringify(content), this.key(channel), taskAad(channel.id, row.id)), assignee, due, done,
        done === row.done ? row.doneAt : done ? now : null, done === row.done ? row.doneBy : done ? me.sub : null, now, row.id,
      );
      if (typeof input.position === "number" && Number.isInteger(input.position)) {
        const ids = this.store.all<{ id: string }>("SELECT id FROM team_tasks WHERE channel_id = ? AND done = 0 ORDER BY position, created_at", channel.id).map((t) => t.id).filter((id) => id !== row.id);
        ids.splice(Math.max(0, Math.min(ids.length, input.position)), 0, row.id);
        ids.forEach((id, i) => this.store.run("UPDATE team_tasks SET position = ? WHERE id = ?", i, id));
      }
    });
    const updated = this.task(row.id);
    this.publishTask(channel, updated, me.sub, done !== row.done ? (done ? "done" : "reopened") : assignee !== row.assignee ? "assigned" : "updated");
    return this.taskView(channel, updated);
  }

  deleteTask(me: FabricIdentity, taskId: string): void {
    const row = this.task(taskId);
    const { channel } = this.writable(me, row.channelId);
    this.store.run("DELETE FROM team_tasks WHERE id = ?", row.id);
    this.publishTask(channel, row, me.sub, "removed");
  }

  private task(id: string): TaskRow {
    const row = this.store.one<TaskRow>("SELECT * FROM team_tasks WHERE id = ?", uuid(id));
    if (!row) throw fail(404, "not found");
    return row;
  }

  /** The person a task is assigned to must be able to read the channel. */
  private taskAssignee(channel: ChannelRow, value: unknown): string {
    if (typeof value !== "string") throw fail(400, "assignee must be a username");
    const member = this.memberByUsername(channel.workspaceId, value);
    const canSee = channel.kind === "public" && member.role !== "guest" ? true : !!this.channelMember(channel.id, member.sub);
    if (!canSee) throw fail(400, "that person can't see this channel; add them first");
    return member.sub;
  }

  private taskContent(channel: ChannelRow, row: TaskRow): { title: string; notes: string } {
    const parsed = JSON.parse(open(row.ciphertext, this.key(channel), taskAad(channel.id, row.id))) as { title: string; notes: string };
    return { title: parsed.title, notes: parsed.notes ?? "" };
  }

  private taskView(channel: ChannelRow, row: TaskRow): TaskView {
    let content: { title: string; notes: string };
    try {
      content = this.taskContent(channel, row);
    } catch {
      content = { title: "(this task could not be read)", notes: "" };
    }
    const ws = channel.workspaceId;
    return {
      id: row.id, channelId: channel.id, channelName: channel.name, channelKind: channel.kind, ...content,
      assignee: row.assignee ? this.person(ws, row.assignee) : null, due: row.due, done: !!row.done,
      doneAt: row.doneAt, doneBy: row.doneBy ? this.person(ws, row.doneBy) : null,
      createdBy: this.person(ws, row.createdBy), createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  private publishTask(channel: ChannelRow, row: TaskRow, sub: string, action: string): void {
    const subs = new Set(this.channelSubs(channel.id));
    if (row.assignee) subs.add(row.assignee);
    this.publish([...subs], { type: "task", workspaceId: channel.workspaceId, channelId: channel.id, taskId: row.id, sub, action, assignee: row.assignee });
  }

  // ---------- user groups ----------

  groups(me: FabricIdentity, workspaceId: string): (GroupRow & { members: string[] })[] {
    this.member(me, workspaceId);
    return this.store.all<GroupRow>("SELECT * FROM team_groups WHERE workspace_id = ? ORDER BY handle", workspaceId)
      .map((g) => ({ ...g, members: this.store.all<{ sub: string }>("SELECT sub FROM team_group_members WHERE group_id = ?", g.id).map((m) => this.username(m.sub)) }));
  }

  saveGroup(me: FabricIdentity, workspaceId: string, input: { handle?: unknown; name?: unknown; members?: unknown }): GroupRow & { members: string[] } {
    const mine = this.member(me, workspaceId);
    if (mine.role === "guest") throw fail(403, "guests cannot manage user groups");
    const handle = String(input.handle ?? "").trim().replace(/^@/, "").toLowerCase();
    if (!HANDLE.test(handle) || SPECIAL.has(handle)) throw fail(400, "handle is invalid");
    if (this.store.one("SELECT m.sub FROM team_members m JOIN users u ON u.sub = m.sub WHERE m.workspace_id = ? AND u.username = ?", workspaceId, handle)) throw fail(409, "a person already uses that handle");
    const name = label(input.name ?? handle, "name", 80);
    const people = this.membersByUsernames(workspaceId, usernames(input.members));
    const existing = this.store.one<GroupRow>("SELECT * FROM team_groups WHERE workspace_id = ? AND handle = ?", workspaceId, handle);
    const id = existing?.id ?? randomUUID();
    this.store.tx(() => {
      if (existing) this.store.run("UPDATE team_groups SET name = ? WHERE id = ?", name, id);
      else this.store.insert("team_groups", { id, workspaceId, handle, name, createdBy: me.sub, createdAt: this.stamp() });
      this.store.run("DELETE FROM team_group_members WHERE group_id = ?", id);
      for (const p of people) this.store.insert("team_group_members", { groupId: id, sub: p.sub });
    });
    return this.groups(me, workspaceId).find((g) => g.id === id)!;
  }

  deleteGroup(me: FabricIdentity, workspaceId: string, handle: string): void {
    const mine = this.member(me, workspaceId);
    const group = this.store.one<GroupRow>("SELECT * FROM team_groups WHERE workspace_id = ? AND handle = ?", workspaceId, handle.toLowerCase());
    if (!group) throw fail(404, "not found");
    if (!isAdmin(mine.role) && group.createdBy !== me.sub) throw fail(403, "only the creator or an admin can delete a group");
    this.store.tx(() => {
      this.store.run("DELETE FROM team_group_members WHERE group_id = ?", group.id);
      this.store.run("DELETE FROM team_groups WHERE id = ?", group.id);
    });
  }

  // ---------- scheduled messages and reminders ----------

  schedule(me: FabricIdentity, channelId: string, input: { text?: unknown; sendAt?: unknown; parentId?: unknown }): ScheduledView {
    const { channel } = this.writable(me, channelId);
    const text = input.text;
    if (typeof text !== "string" || text.trim() === "") throw fail(400, "text is required");
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    const sendAt = this.future(input.sendAt, "sendAt");
    let parentId: string | null = null;
    if (typeof input.parentId === "string" && input.parentId) {
      const parent = this.message(input.parentId);
      if (parent.channelId !== channelId) throw fail(404, "not found");
      parentId = parent.parentId ?? parent.id;
    }
    if (!this.mayPost(channel, me.sub, !!parentId)) throw fail(403, "only admins and the channel creator can post in this channel");
    if (this.store.count("SELECT COUNT(*) FROM team_scheduled WHERE sender = ?", me.sub) >= 100) throw fail(400, "you can schedule up to 100 messages");
    const id = randomUUID();
    const row: ScheduledRow = { id, channelId, sender: me.sub, ciphertext: seal(text, this.key(channel), messageAad(channelId, id)), parentId, sendAt, createdAt: this.stamp() };
    this.store.insert("team_scheduled", row);
    return this.scheduledView(me, row);
  }

  scheduledList(me: FabricIdentity, workspaceId: string): ScheduledView[] {
    this.member(me, workspaceId);
    return this.store.all<ScheduledRow>(
      "SELECT s.* FROM team_scheduled s JOIN team_channels c ON c.id = s.channel_id WHERE s.sender = ? AND c.workspace_id = ? ORDER BY s.send_at", me.sub, workspaceId,
    ).map((r) => this.scheduledView(me, r));
  }

  cancelScheduled(me: FabricIdentity, id: string): void {
    if (this.store.run("DELETE FROM team_scheduled WHERE id = ? AND sender = ?", uuid(id), me.sub) === 0) throw fail(404, "not found");
  }

  remind(me: FabricIdentity, workspaceId: string, text: unknown, at: unknown): ReminderView {
    this.member(me, workspaceId);
    if (typeof text !== "string" || text.trim() === "") throw fail(400, "text is required");
    if (text.length > 1000) throw fail(400, "a reminder can be up to 1,000 characters");
    const remindAt = this.future(at, "at");
    if (this.store.count("SELECT COUNT(*) FROM team_reminders WHERE sub = ? AND done = 0", me.sub) >= 200) throw fail(400, "you have too many open reminders");
    const id = randomUUID();
    const row: ReminderRow = { id, workspaceId, sub: me.sub, sealedText: seal(text.trim(), this.masterKey, reminderAad(id)), remindAt, done: 0, firedAt: null, messageId: null, createdAt: this.stamp() };
    this.store.insert("team_reminders", row);
    return this.reminderView(row);
  }

  reminders(me: FabricIdentity, workspaceId: string): ReminderView[] {
    this.member(me, workspaceId);
    return this.store.all<ReminderRow>("SELECT * FROM team_reminders WHERE sub = ? AND workspace_id = ? ORDER BY done, remind_at", me.sub, workspaceId).map((r) => this.reminderView(r));
  }

  updateReminder(me: FabricIdentity, id: string, input: { done?: unknown; at?: unknown }): ReminderView {
    const row = this.store.one<ReminderRow>("SELECT * FROM team_reminders WHERE id = ? AND sub = ?", uuid(id), me.sub);
    if (!row) throw fail(404, "not found");
    if (input.done !== undefined) this.store.run("UPDATE team_reminders SET done = ? WHERE id = ?", input.done === true ? 1 : 0, row.id);
    if (input.at !== undefined) this.store.run("UPDATE team_reminders SET remind_at = ?, fired_at = NULL, done = 0 WHERE id = ?", this.future(input.at, "at"), row.id);
    return this.reminderView(this.store.one<ReminderRow>("SELECT * FROM team_reminders WHERE id = ?", row.id)!);
  }

  deleteReminder(me: FabricIdentity, id: string): void {
    if (this.store.run("DELETE FROM team_reminders WHERE id = ? AND sub = ?", uuid(id), me.sub) === 0) throw fail(404, "not found");
  }

  /** Send due scheduled messages and fire due reminders. Call every few seconds. */
  tick(): { sent: number; reminded: number } {
    const now = this.clock().toISOString();
    let sent = 0;
    let reminded = 0;
    try {
      this.sweepRetention();
    } catch (error) {
      console.warn(`retention sweep failed: ${error instanceof Error ? error.message : "error"}`);
    }
    for (const s of this.store.all<ScheduledRow>("SELECT * FROM team_scheduled WHERE send_at <= ? ORDER BY send_at LIMIT 100", now)) {
      this.store.run("DELETE FROM team_scheduled WHERE id = ?", s.id);
      try {
        const channel = this.channel(s.channelId);
        const author = this.users.findUserBySub(s.sender);
        if (!author || channel.archivedAt || !this.channelMember(channel.id, s.sender)) continue;
        const text = open(s.ciphertext, this.key(channel), messageAad(channel.id, s.id));
        const parent = s.parentId ? this.store.one<TeamMessageRow>("SELECT * FROM team_messages WHERE id = ?", s.parentId) : null;
        this.insertMessage(channel, s.sender, text, { id: s.id, parent: parent && !(parent.deletedAt && parent.replyCount === 0) ? parent : null, alsoInChannel: false, fileIds: [] });
        sent += 1;
      } catch (error) {
        console.warn(`scheduled message not sent: ${error instanceof Error ? error.message : "error"}`);
      }
    }
    for (const r of this.store.all<ReminderRow>("SELECT * FROM team_reminders WHERE fired_at IS NULL AND done = 0 AND remind_at <= ? LIMIT 100", now)) {
      try {
        const text = open(r.sealedText, this.masterKey, reminderAad(r.id));
        const messageId = this.deliverReminder(r.workspaceId, r.sub, `Reminder: ${text}`);
        this.store.run("UPDATE team_reminders SET fired_at = ?, message_id = ? WHERE id = ?", now, messageId, r.id);
        reminded += 1;
      } catch (error) {
        this.store.run("UPDATE team_reminders SET fired_at = ? WHERE id = ?", now, r.id);
        console.warn(`reminder not delivered: ${error instanceof Error ? error.message : "error"}`);
      }
    }
    for (const s of this.store.all<{ sub: string; messageId: string }>("SELECT sub, message_id FROM team_saved WHERE remind_at IS NOT NULL AND remind_at <= ? AND done = 0 LIMIT 100", now)) {
      this.store.run("UPDATE team_saved SET remind_at = NULL WHERE sub = ? AND message_id = ?", s.sub, s.messageId);
      const msg = this.store.one<TeamMessageRow>("SELECT * FROM team_messages WHERE id = ?", s.messageId);
      if (!msg) continue;
      const channel = this.channel(msg.channelId);
      try {
        this.deliverReminder(channel.workspaceId, s.sub, `Reminder about a saved message in ${channelLabel(channel)}: fabric:message/${msg.id}`);
        reminded += 1;
      } catch {
        // The member left the workspace.
      }
    }
    for (const w of this.store.all<WorkflowRow>("SELECT * FROM team_workflows WHERE kind = 'recurring' AND paused = 0 AND next_run_at <= ? ORDER BY next_run_at LIMIT 100", now)) {
      const next = nextRun(w.every ?? "day", w.atMinute ?? 540, w.weekday, w.tzOffset, this.clock());
      try {
        const channel = this.channel(w.channelId);
        if (channel.archivedAt || !this.channelMember(channel.id, w.createdBy)) {
          this.store.run("UPDATE team_workflows SET paused = 1 WHERE id = ?", w.id);
          continue;
        }
        this.store.run("UPDATE team_workflows SET next_run_at = ?, last_run_at = ? WHERE id = ?", next, now, w.id);
        const text = open(w.ciphertext, this.key(channel), workflowAad(channel.id, w.id));
        this.insertMessage(channel, w.createdBy, text, { id: randomUUID(), parent: null, alsoInChannel: false, fileIds: [], app: { id: w.id, name: w.name } });
        sent += 1;
      } catch (error) {
        this.store.run("UPDATE team_workflows SET next_run_at = ? WHERE id = ?", next, w.id);
        console.warn(`workflow not run: ${error instanceof Error ? error.message : "error"}`);
      }
    }
    return { sent, reminded };
  }

  // ---------- workflows ----------

  /**
   * A channel workflow. "welcome" sends its text to each person who joins the channel, in their
   * own direct-message space ({name} becomes their name). "recurring" posts its text in the
   * channel every day, every weekday or once a week at `at` (HH:MM, in the creator's time zone).
   * The text is sealed with the channel key.
   */
  createWorkflow(me: FabricIdentity, channelId: string, input: { kind?: unknown; name?: unknown; text?: unknown; every?: unknown; at?: unknown; weekday?: unknown; tzOffset?: unknown }): WorkflowView {
    const { channel, ws } = this.writable(me, channelId);
    if (ws.role === "guest") throw fail(403, "guests cannot add workflows");
    if (channel.kind === "dm") throw fail(400, "workflows run in channels");
    if (input.kind !== "welcome" && input.kind !== "recurring") throw fail(400, "kind must be welcome or recurring");
    if (this.store.count("SELECT COUNT(*) FROM team_workflows WHERE channel_id = ?", channelId) >= TEAM_LIMITS.workflowsPerChannel) throw fail(400, "this channel has too many workflows");
    const name = label(input.name ?? (input.kind === "welcome" ? "Welcome" : "Reminder"), "name", 60);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw fail(400, "text is required");
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    const tzOffset = typeof input.tzOffset === "number" && Number.isInteger(input.tzOffset) && Math.abs(input.tzOffset) <= 14 * 60 ? input.tzOffset : 0;
    let every: WorkflowEvery | null = null;
    let atMinute: number | null = null;
    let weekday: number | null = null;
    let nextRunAt: string | null = null;
    if (input.kind === "recurring") {
      if (input.every !== "day" && input.every !== "weekday" && input.every !== "week") throw fail(400, "every must be day, weekday or week");
      every = input.every;
      const m = typeof input.at === "string" ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(input.at.trim()) : null;
      if (!m) throw fail(400, "at must be a time like 09:30");
      atMinute = Number(m[1]) * 60 + Number(m[2]);
      if (every === "week") {
        if (typeof input.weekday !== "number" || !Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) throw fail(400, "weekday must be 0 (Sunday) to 6");
        weekday = input.weekday;
      }
      nextRunAt = nextRun(every, atMinute, weekday, tzOffset, this.clock());
    }
    const id = randomUUID();
    const row: WorkflowRow = {
      id, workspaceId: channel.workspaceId, channelId, kind: input.kind, name, ciphertext: seal(text, this.key(channel), workflowAad(channel.id, id)),
      every, atMinute, weekday, tzOffset, nextRunAt, paused: 0, createdBy: me.sub, createdAt: this.stamp(), lastRunAt: null,
    };
    this.store.insert("team_workflows", row);
    this.system(channel, me.sub, `added the workflow “${name}”`);
    return this.workflowView(row);
  }

  workflows(me: FabricIdentity, channelId: string): WorkflowView[] {
    this.readable(me, channelId);
    return this.store.all<WorkflowRow>("SELECT * FROM team_workflows WHERE channel_id = ? ORDER BY created_at", channelId).map((w) => this.workflowView(w));
  }

  /** Pause or resume a workflow. The person who made it, or an admin. */
  updateWorkflow(me: FabricIdentity, id: string, input: { paused?: unknown }): WorkflowView {
    const row = this.ownWorkflow(me, id);
    if (typeof input.paused === "boolean") {
      const next = !input.paused && row.kind === "recurring" ? nextRun(row.every ?? "day", row.atMinute ?? 540, row.weekday, row.tzOffset, this.clock()) : row.nextRunAt;
      this.store.run("UPDATE team_workflows SET paused = ?, next_run_at = ? WHERE id = ?", input.paused ? 1 : 0, next, row.id);
    }
    return this.workflowView(this.store.one<WorkflowRow>("SELECT * FROM team_workflows WHERE id = ?", row.id)!);
  }

  deleteWorkflow(me: FabricIdentity, id: string): void {
    const row = this.ownWorkflow(me, id);
    this.store.run("DELETE FROM team_workflows WHERE id = ?", row.id);
  }

  private ownWorkflow(me: FabricIdentity, id: string): WorkflowRow {
    const row = this.store.one<WorkflowRow>("SELECT * FROM team_workflows WHERE id = ?", uuid(id));
    if (!row) throw fail(404, "workflow not found");
    const { ws } = this.readable(me, row.channelId);
    if (row.createdBy !== me.sub && !isAdmin(ws.role)) throw fail(403, "only the person who made it or an admin can change a workflow");
    return row;
  }

  /** Run the channel's welcome workflows for someone who just joined. Never fails the join. */
  private welcome(channel: ChannelRow, sub: string): void {
    for (const w of this.store.all<WorkflowRow>("SELECT * FROM team_workflows WHERE channel_id = ? AND kind = 'welcome' AND paused = 0", channel.id)) {
      try {
        const text = open(w.ciphertext, this.key(channel), workflowAad(channel.id, w.id)).replaceAll("{name}", this.person(channel.workspaceId, sub).displayName);
        this.deliverReminder(channel.workspaceId, sub, text, { id: w.id, name: `${w.name} · #${channel.name ?? ""}` });
      } catch (error) {
        console.warn(`welcome workflow not delivered: ${error instanceof Error ? error.message : "error"}`);
      }
    }
  }

  private workflowView(w: WorkflowRow): WorkflowView {
    const channel = this.channel(w.channelId);
    let text = "";
    try {
      text = open(w.ciphertext, this.key(channel), workflowAad(channel.id, w.id));
    } catch {
      text = "";
    }
    const at = w.atMinute === null ? null : `${String(Math.floor(w.atMinute / 60)).padStart(2, "0")}:${String(w.atMinute % 60).padStart(2, "0")}`;
    return {
      id: w.id, channelId: w.channelId, kind: w.kind, name: w.name, text, every: w.every, at, weekday: w.weekday, tzOffset: w.tzOffset,
      nextRunAt: w.paused ? null : w.nextRunAt, paused: !!w.paused, createdBy: this.person(w.workspaceId, w.createdBy), createdAt: w.createdAt, lastRunAt: w.lastRunAt,
    };
  }

  // ---------- activity, threads, unreads, search ----------

  activity(me: FabricIdentity, workspaceId: string): ActivityItem[] {
    this.member(me, workspaceId);
    const items: ActivityItem[] = [];
    const visible = "(c.kind = 'public' OR EXISTS (SELECT 1 FROM team_channel_members cm WHERE cm.channel_id = c.id AND cm.sub = ?))";
    for (const m of this.store.all<{ messageId: string; createdAt: string }>(
      `SELECT x.message_id, x.created_at FROM team_mentions x JOIN team_channels c ON c.id = x.channel_id
       WHERE x.sub = ? AND c.workspace_id = ? AND ${visible} ORDER BY x.created_at DESC LIMIT 50`, me.sub, workspaceId, me.sub,
    )) {
      const msg = this.message(m.messageId);
      if (msg.deletedAt) continue;
      const self = msg.sender === me.sub;
      items.push({ kind: self && msg.kind === "system" ? "reminder" : "mention", at: msg.createdAt, actor: this.person(workspaceId, msg.sender), message: this.view(me, msg) });
    }
    for (const r of this.store.all<TeamMessageRow>(
      `SELECT r.* FROM team_messages r JOIN team_channels c ON c.id = r.channel_id
       WHERE c.workspace_id = ? AND ${visible} AND r.parent_id IS NOT NULL AND r.sender <> ? AND r.deleted_at IS NULL
         AND r.parent_id IN (SELECT id FROM team_messages WHERE sender = ? UNION SELECT parent_id FROM team_messages WHERE sender = ? AND parent_id IS NOT NULL
                             UNION SELECT parent_id FROM team_thread_follows WHERE sub = ? AND following = 1)
         AND r.parent_id NOT IN (SELECT parent_id FROM team_thread_follows WHERE sub = ? AND following = 0)
       ORDER BY r.created_at DESC LIMIT 50`, workspaceId, me.sub, me.sub, me.sub, me.sub, me.sub, me.sub,
    )) {
      if (items.some((i) => i.message.id === r.id)) continue;
      items.push({ kind: "reply", at: r.createdAt, actor: this.person(workspaceId, r.sender), message: this.view(me, r) });
    }
    for (const x of this.store.all<{ messageId: string; sub: string; emoji: string; createdAt: string }>(
      `SELECT x.* FROM team_reactions x JOIN team_messages m ON m.id = x.message_id JOIN team_channels c ON c.id = m.channel_id
       WHERE m.sender = ? AND x.sub <> ? AND c.workspace_id = ? AND ${visible} ORDER BY x.created_at DESC LIMIT 50`, me.sub, me.sub, workspaceId, me.sub,
    )) {
      items.push({ kind: "reaction", at: x.createdAt, actor: this.person(workspaceId, x.sub), emoji: x.emoji, message: this.view(me, this.message(x.messageId)) });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
  }

  threads(me: FabricIdentity, workspaceId: string): { parent: MessageView; latest: MessageView[]; channel: ChannelView }[] {
    this.member(me, workspaceId);
    return this.store.all<TeamMessageRow>(
      `SELECT p.* FROM team_messages p JOIN team_channels c ON c.id = p.channel_id
       WHERE c.workspace_id = ? AND p.parent_id IS NULL AND p.reply_count > 0
         AND (p.sender = ? OR EXISTS (SELECT 1 FROM team_messages r WHERE r.parent_id = p.id AND r.sender = ?)
              OR EXISTS (SELECT 1 FROM team_mentions x JOIN team_messages r ON r.id = x.message_id WHERE x.sub = ? AND (r.id = p.id OR r.parent_id = p.id))
              OR EXISTS (SELECT 1 FROM team_thread_follows f WHERE f.parent_id = p.id AND f.sub = ? AND f.following = 1))
         AND NOT EXISTS (SELECT 1 FROM team_thread_follows f WHERE f.parent_id = p.id AND f.sub = ? AND f.following = 0)
       ORDER BY p.last_reply_at DESC LIMIT 30`, workspaceId, me.sub, me.sub, me.sub, me.sub, me.sub,
    ).filter((p) => this.canRead(me, p.channelId)).map((p) => ({
      parent: this.view(me, p),
      latest: this.store.all<TeamMessageRow>("SELECT * FROM team_messages WHERE parent_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 3", p.id).reverse().map((r) => this.view(me, r)),
      channel: this.channelView(me, this.channel(p.channelId)),
    }));
  }

  unreads(me: FabricIdentity, workspaceId: string): { channel: ChannelView; messages: MessageView[] }[] {
    const bar = this.sidebar(me, workspaceId);
    return [...bar.channels, ...bar.direct].filter((c) => c.unread > 0 && !c.muted).map((c) => ({
      channel: c,
      messages: this.store.all<TeamMessageRow>(
        `SELECT * FROM team_messages WHERE channel_id = ? AND (parent_id IS NULL OR also_in_channel = 1) AND deleted_at IS NULL
         AND sender <> ? AND created_at > ? ORDER BY created_at DESC LIMIT 20`, c.id, me.sub, c.lastReadAt ?? "",
      ).reverse().map((r) => this.view(me, r)),
    }));
  }

  /**
   * Search messages, channels, people and files.
   * Message filters: in:#channel, in:@person, from:@person, has:link, has:file, has:reaction, has:pin,
   * is:thread, is:saved, before:YYYY-MM-DD, after:YYYY-MM-DD, during:YYYY-MM-DD, "exact phrase".
   */
  search(me: FabricIdentity, workspaceId: string, query: string): { messages: MessageView[]; channels: ChannelView[]; people: PersonView[]; files: FileView[]; scanned: number } {
    this.member(me, workspaceId);
    const q = parseQuery(query);
    const where: string[] = ["c.workspace_id = ?", "m.deleted_at IS NULL", "m.kind = 'user'"];
    const params: (string | number)[] = [workspaceId];
    where.push("(c.kind = 'public' OR EXISTS (SELECT 1 FROM team_channel_members cm WHERE cm.channel_id = c.id AND cm.sub = ?))");
    params.push(me.sub);
    if (q.inChannel) {
      where.push("c.name = ?");
      params.push(q.inChannel);
    }
    if (q.inPerson) {
      const other = this.users.findUserByUsername(me.issuer, q.inPerson);
      where.push("c.kind = 'dm' AND c.dm_key = ?");
      params.push([me.sub, other?.sub ?? "-"].sort().join(","));
    }
    if (q.from) {
      const who = this.users.findUserByUsername(me.issuer, q.from === "me" ? me.username : q.from);
      where.push("m.sender = ?");
      params.push(who?.sub ?? "-");
    }
    if (q.before) { where.push("m.created_at < ?"); params.push(q.before); }
    if (q.after) { where.push("m.created_at >= ?"); params.push(q.after); }
    if (q.has.has("file")) where.push("EXISTS (SELECT 1 FROM team_files f WHERE f.message_id = m.id)");
    if (q.has.has("reaction")) where.push("EXISTS (SELECT 1 FROM team_reactions x WHERE x.message_id = m.id)");
    if (q.has.has("pin")) where.push("EXISTS (SELECT 1 FROM team_pins p WHERE p.message_id = m.id)");
    if (q.is.has("thread")) where.push("(m.parent_id IS NOT NULL OR m.reply_count > 0)");
    if (q.is.has("saved")) { where.push("EXISTS (SELECT 1 FROM team_saved s WHERE s.message_id = m.id AND s.sub = ?)"); params.push(me.sub); }
    const rows = this.store.all<TeamMessageRow>(
      `SELECT m.* FROM team_messages m JOIN team_channels c ON c.id = m.channel_id WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC LIMIT ?`,
      ...params, TEAM_LIMITS.searchScan,
    );
    const messages: MessageView[] = [];
    for (const row of rows) {
      if (messages.length >= 50) break;
      const channel = this.channel(row.channelId);
      let text: string;
      try {
        text = open(row.ciphertext, this.key(channel), messageAad(channel.id, row.id));
      } catch {
        continue;
      }
      const lower = text.toLowerCase();
      if (q.terms.some((t) => !lower.includes(t))) continue;
      if (q.has.has("link") && !/https?:\/\//i.test(text)) continue;
      messages.push(this.view(me, row, text));
    }
    const plain = q.terms.join(" ");
    const filtered = q.inChannel || q.inPerson || q.from || q.has.size || q.is.size || q.before || q.after;
    return {
      messages,
      channels: !plain || filtered ? [] : this.browseChannels(me, workspaceId, plain).slice(0, 10),
      people: !plain || filtered ? [] : this.people(me, workspaceId, plain).slice(0, 10),
      files: !plain || filtered ? [] : this.files(me, workspaceId).filter((f) => f.name.toLowerCase().includes(plain)).slice(0, 10),
      scanned: rows.length,
    };
  }

  typing(me: FabricIdentity, channelId: string, parentId: string | null): void {
    const { channel } = this.writable(me, channelId);
    this.publish(this.channelSubs(channelId).filter((s) => s !== me.sub), { type: "typing", workspaceId: channel.workspaceId, channelId, parentId, sub: me.sub, username: me.username });
  }

  /** Workspaces the person belongs to, for routing live events. */
  workspaceIds(sub: string): string[] {
    return this.store.all<{ workspaceId: string }>("SELECT workspace_id FROM team_members WHERE sub = ? AND deactivated_at IS NULL", sub).map((r) => r.workspaceId);
  }

  // ---------- slash commands ----------

  private command(me: FabricIdentity, channelId: string, text: string, tzOffset: number): SendResult {
    const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text);
    if (!match) throw fail(400, "unknown command");
    const name = match[1]!.toLowerCase();
    const rest = (match[2] ?? "").trim();
    const { channel } = this.readable(me, channelId);
    const ws = channel.workspaceId;
    const plain = (body: string) => this.send(me, channelId, { text: body });
    switch (name) {
      case "me":
        if (!rest) throw fail(400, "usage: /me text");
        return plain(`_${rest}_`);
      case "shrug":
        return plain(`${rest ? `${rest} ` : ""}¯\\_(ツ)_/¯`);
      case "topic":
      case "purpose":
        this.updateChannel(me, channelId, { [name]: rest });
        return { ephemeral: rest ? `The ${name} is now: ${rest}` : `The ${name} was cleared.` };
      case "rename":
        this.updateChannel(me, channelId, { name: rest });
        return { ephemeral: `Renamed to #${channelName(rest)}.` };
      case "invite":
      case "add":
        this.invite(me, channelId, rest.split(/[\s,]+/).filter(Boolean));
        return { ephemeral: "Added." };
      case "kick":
      case "remove": {
        const target = rest.replace(/^@/, "");
        this.kick(me, channelId, target);
        return { ephemeral: `Removed @${target}.` };
      }
      case "leave":
      case "part":
        this.leaveChannel(me, channelId);
        return { ephemeral: "You left." };
      case "join": {
        const target = channelName(rest.replace(/^#/, ""));
        const row = this.store.one<ChannelRow>("SELECT * FROM team_channels WHERE workspace_id = ? AND name = ?", ws, target);
        if (!row) throw fail(404, `no channel named #${target}`);
        this.joinChannel(me, row.id);
        return { ephemeral: `Joined #${target}.`, channelId: row.id };
      }
      case "archive":
        this.archiveChannel(me, channelId, true);
        return { ephemeral: "Archived." };
      case "msg":
      case "dm": {
        const m = /^@?([a-z0-9._-]+)\s+([\s\S]+)$/i.exec(rest);
        if (!m) throw fail(400, "usage: /dm @person message");
        const dm = this.openConversation(me, ws, [m[1]!]);
        const result = this.send(me, dm.id, { text: m[2]! });
        return { ...result, channelId: dm.id };
      }
      case "remind": {
        const parsed = parseReminder(rest, this.clock(), tzOffset);
        if (!parsed) throw fail(400, "usage: /remind me to [what] in 10 minutes | at 15:00 | tomorrow");
        const r = this.remind(me, ws, parsed.text, parsed.at);
        return { ephemeral: `I will remind you “${parsed.text}” at ${r.remindAt}.` };
      }
      case "status": {
        if (!rest || rest === "clear") {
          this.setStatus(me, ws, { emoji: null, text: null });
          return { ephemeral: "Status cleared." };
        }
        const [first = "", ...words] = rest.split(/\s+/);
        const emoji = /^:[a-z0-9_+-]+:$/i.test(first) || !/[a-z0-9]/i.test(first) ? first : null;
        this.setStatus(me, ws, { emoji, text: emoji ? words.join(" ") : rest });
        return { ephemeral: "Status set." };
      }
      case "away":
        this.setPresence(me, ws, { away: !this.member(me, ws).away });
        return { ephemeral: this.member(me, ws).away ? "You are set to away." : "You are active." };
      case "active":
        this.setPresence(me, ws, { away: false });
        return { ephemeral: "You are active." };
      case "dnd": {
        if (rest === "off" || rest === "end") {
          this.setPresence(me, ws, { dndUntil: null });
          return { ephemeral: "Notifications are back on." };
        }
        const ms = duration(rest || "1h");
        if (!ms) throw fail(400, "usage: /dnd 30m | 2h | off");
        const until = new Date(this.clock().getTime() + ms).toISOString();
        this.setPresence(me, ws, { dndUntil: until });
        return { ephemeral: `Notifications paused until ${until}.` };
      }
      case "mute":
      case "unmute":
        this.setChannelPrefs(me, channelId, { muted: name === "mute" });
        return { ephemeral: name === "mute" ? "Channel muted." : "Channel unmuted." };
      case "who":
        return { ephemeral: `In ${channelLabel(channel)}: ${this.channelPeople(me, channelId).map((p) => `@${p.username}`).join(", ")}` };
      case "poll": {
        const flags = { anonymous: /(^|\s)--anonymous(?=\s|$)/i.test(rest), multiple: /(^|\s)--multiple(?=\s|$)/i.test(rest) };
        const body = rest.replace(/(^|\s)--(anonymous|multiple)(?=\s|$)/gi, " ").trim();
        const quoted = [...body.matchAll(/"([^"]+)"|\u201c([^\u201d]+)\u201d/g)].map((m) => (m[1] ?? m[2] ?? "").trim()).filter(Boolean);
        const parts = quoted.length >= 3 ? quoted : body.split("|").map((p) => p.trim()).filter(Boolean);
        if (parts.length < 3) throw fail(400, 'usage: /poll "Question" "Option" "Option" [--anonymous] [--multiple]');
        return { message: this.createPoll(me, channelId, { question: parts[0], options: parts.slice(1), ...flags }) };
      }
      case "help":
        return { ephemeral: HELP };
      default:
        throw fail(400, `unknown command /${name}. Try /help`);
    }
  }

  // ---------- huddles ----------
  //
  // A huddle is a live audio/video call in a channel or conversation. The server only tracks who is
  // in it and relays WebRTC signalling (session descriptions and ICE candidates) between them over
  // the event stream; audio and video go directly between browsers. Nothing about a huddle is stored.

  huddle(me: FabricIdentity, channelId: string): HuddleView | null {
    this.readable(me, channelId);
    const h = this.huddles.get(channelId);
    return h ? this.huddleView(h) : null;
  }

  /** Join (or start) the huddle in a channel. You can be in one huddle at a time. */
  joinHuddle(me: FabricIdentity, channelId: string): HuddleView {
    const { channel } = this.writable(me, channelId);
    for (const other of [...this.huddles.values()]) if (other.channelId !== channelId && other.people.has(me.sub)) this.leaveHuddle(me, other.channelId);
    let h = this.huddles.get(channelId);
    if (h && !h.people.has(me.sub) && h.people.size >= TEAM_LIMITS.huddlePeople) throw fail(400, `a huddle holds up to ${TEAM_LIMITS.huddlePeople} people`);
    const now = this.clock().toISOString();
    if (!h) {
      h = { channelId, workspaceId: channel.workspaceId, startedAt: now, startedBy: me.sub, people: new Map() };
      this.huddles.set(channelId, h);
      this.system(channel, me.sub, "started a huddle");
    }
    if (!h.people.has(me.sub)) h.people.set(me.sub, { joinedAt: now, muted: false, video: false, screen: false, hand: false });
    this.publishHuddle(h, me.sub, "joined");
    return this.huddleView(h);
  }

  leaveHuddle(me: FabricIdentity, channelId: string): void {
    const h = this.huddles.get(channelId);
    if (!h || !h.people.delete(me.sub)) return;
    this.endIfEmpty(h, me.sub);
  }

  /**
   * Tell the others whether you are muted, on camera, sharing your screen or have your hand raised.
   * `lower` lowers someone else's hand; the person who started the huddle can do that, like a host.
   */
  updateHuddle(me: FabricIdentity, channelId: string, input: { muted?: unknown; video?: unknown; screen?: unknown; hand?: unknown; lower?: unknown }): HuddleView {
    const h = this.huddles.get(channelId);
    const p = h?.people.get(me.sub);
    if (!h || !p) throw fail(404, "you are not in this huddle");
    if (typeof input.muted === "boolean") p.muted = input.muted;
    if (typeof input.video === "boolean") p.video = input.video;
    if (typeof input.screen === "boolean") p.screen = input.screen;
    if (typeof input.hand === "boolean") p.hand = input.hand;
    if (input.lower !== undefined) {
      const other = typeof input.lower === "string" ? h.people.get(input.lower) : undefined;
      if (!other) throw fail(404, "that person is not in this huddle");
      if (h.startedBy !== me.sub && input.lower !== me.sub) throw fail(403, "only the person who started the huddle can lower someone's hand");
      other.hand = false;
    }
    this.publishHuddle(h, me.sub, "updated");
    return this.huddleView(h);
  }

  /**
   * Relay one WebRTC signalling message to another person in the same huddle: either
   * { description: { type, sdp } } or { candidate: {...} }. It goes only to that person.
   */
  signalHuddle(me: FabricIdentity, channelId: string, input: { to?: unknown; data?: unknown }): void {
    const h = this.huddles.get(channelId);
    if (!h || !h.people.has(me.sub)) throw fail(404, "you are not in this huddle");
    const to = typeof input.to === "string" ? input.to : "";
    if (!h.people.has(to) || to === me.sub) throw fail(404, "that person is not in this huddle");
    const data = input.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) throw fail(400, "data is required");
    const d = data as Record<string, unknown>;
    const description = d.description as Record<string, unknown> | undefined;
    const valid = description
      ? (description.type === "offer" || description.type === "answer") && typeof description.sdp === "string" && description.sdp.length <= 40_000
      : d.candidate === null || (typeof d.candidate === "object" && d.candidate !== null && JSON.stringify(d.candidate).length <= 2_000);
    if (!valid) throw fail(400, "signal is not a session description or ICE candidate");
    this.publish([to], {
      type: "huddle-signal", workspaceId: h.workspaceId, channelId, from: me.sub,
      data: description ? { description: { type: description.type, sdp: description.sdp } } : { candidate: d.candidate },
    });
  }

  /** Send a quick emoji reaction to everyone in the huddle. Nothing is stored. */
  reactHuddle(me: FabricIdentity, channelId: string, emoji: unknown): void {
    const h = this.huddles.get(channelId);
    if (!h || !h.people.has(me.sub)) throw fail(404, "you are not in this huddle");
    const e = emojiOf(emoji);
    const key = `${channelId}:${me.sub}`;
    const now = this.clock().getTime();
    if (now - (this.huddleReactedAt.get(key) ?? -Infinity) < TEAM_LIMITS.huddleReactionMs) throw fail(429, "slow down");
    this.huddleReactedAt.set(key, now);
    this.publish([...h.people.keys()], { type: "huddle-reaction", workspaceId: h.workspaceId, channelId, from: me.sub, emoji: e });
  }

  private leaveAllHuddles(sub: string): void {
    for (const h of [...this.huddles.values()]) if (h.people.delete(sub)) this.endIfEmpty(h, sub);
  }

  private endIfEmpty(h: Huddle, sub: string): void {
    if (h.people.size > 0) {
      this.publishHuddle(h, sub, "left");
      return;
    }
    this.huddles.delete(h.channelId);
    for (const key of this.huddleReactedAt.keys()) if (key.startsWith(`${h.channelId}:`)) this.huddleReactedAt.delete(key);
    const minutes = Math.max(1, Math.round((this.clock().getTime() - Date.parse(h.startedAt)) / 60_000));
    try {
      this.system(this.channel(h.channelId), sub, `ended the huddle after ${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
    } catch {
      // The channel is gone.
    }
    this.publish(this.channelSubs(h.channelId), { type: "huddle", workspaceId: h.workspaceId, channelId: h.channelId, sub, action: "ended" });
  }

  private publishHuddle(h: Huddle, sub: string, action: string): void {
    this.publish(this.channelSubs(h.channelId), { type: "huddle", workspaceId: h.workspaceId, channelId: h.channelId, sub, action, people: h.people.size });
  }

  private huddleView(h: Huddle): HuddleView {
    return {
      channelId: h.channelId, startedAt: h.startedAt, startedBy: h.startedBy, iceServers: this.iceServers,
      people: [...h.people].map(([sub, p]) => {
        const person = this.person(h.workspaceId, sub);
        return { sub, username: person.username, displayName: person.displayName, ...p };
      }),
    };
  }

  // ---------- export ----------

  /**
   * Everything an admin needs to take a workspace's history elsewhere, as plain JSON: people,
   * channels, members and messages (text decrypted, with threads, reactions, pins, polls and file
   * names). Admins export public channels; owners may add private channels. Direct and group
   * messages are never exported. File contents are not included. The export is announced in the
   * workspace's default channel so members know it happened.
   */
  exportWorkspace(me: FabricIdentity, workspaceId: string, opts: { includePrivate?: boolean } = {}): WorkspaceExport {
    const mine = this.admin(me, workspaceId);
    if (opts.includePrivate && mine.role !== "owner") throw fail(403, "only an owner can export private channels");
    const ws = this.workspace(workspaceId);
    const kinds = opts.includePrivate ? ["public", "private"] : ["public"];
    const name = (sub: string) => this.username(sub);
    const channels = this.store.all<ChannelRow>(
      `SELECT * FROM team_channels WHERE workspace_id = ? AND kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY created_at`, workspaceId, ...kinds,
    ).map((c) => {
      const key = this.key(c);
      const messages = this.store.all<TeamMessageRow>("SELECT * FROM team_messages WHERE channel_id = ? AND deleted_at IS NULL ORDER BY created_at", c.id).map((m) => {
        let text: string | null;
        try {
          text = open(m.ciphertext, key, messageAad(c.id, m.id));
        } catch {
          text = null;
        }
        const poll = this.store.one<PollRow>("SELECT * FROM team_polls WHERE message_id = ?", m.id);
        let pollOut: ExportedMessage["poll"] = null;
        if (poll) {
          try {
            const votes = this.store.all<{ sub: string; choice: number }>("SELECT sub, choice FROM team_poll_votes WHERE message_id = ?", m.id);
            pollOut = {
              anonymous: !!poll.anonymous, multiple: !!poll.multiple, closed: !!poll.closedAt,
              options: this.pollOptions(c, poll).map((o, i) => {
                const subs = votes.filter((v) => v.choice === i).map((v) => v.sub);
                return { text: o, votes: subs.length, ...(poll.anonymous ? {} : { voters: subs.map(name) }) };
              }),
            };
          } catch {
            pollOut = null;
          }
        }
        const reactions = new Map<string, string[]>();
        for (const r of this.store.all<{ emoji: string; sub: string }>("SELECT emoji, sub FROM team_reactions WHERE message_id = ? ORDER BY created_at", m.id)) {
          reactions.set(r.emoji, [...(reactions.get(r.emoji) ?? []), name(r.sub)]);
        }
        return {
          id: m.id, user: name(m.sender), app: m.appName ?? null, kind: m.kind, text, ts: m.createdAt, edited: m.editedAt,
          threadParent: m.parentId, replyCount: m.replyCount, alsoInChannel: !!m.alsoInChannel,
          reactions: [...reactions].map(([emoji, users]) => ({ emoji, users })),
          files: this.store.all<FileRow>("SELECT * FROM team_files WHERE message_id = ? ORDER BY created_at", m.id).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size })),
          pinned: !!this.store.one("SELECT message_id FROM team_pins WHERE message_id = ?", m.id),
          poll: pollOut,
        } satisfies ExportedMessage;
      });
      return {
        id: c.id, name: c.name ?? "", kind: c.kind as "public" | "private", topic: c.topic, purpose: c.purpose,
        createdBy: name(c.createdBy), createdAt: c.createdAt, archived: !!c.archivedAt, isDefault: !!c.isDefault,
        members: this.channelSubs(c.id).map(name), messages,
      };
    });
    const people = this.store.all<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? ORDER BY joined_at", workspaceId).map((m) => ({
      username: name(m.sub), displayName: this.person(workspaceId, m.sub).displayName, title: m.title, role: m.role,
      joinedAt: m.joinedAt, deactivated: !!m.deactivatedAt,
    }));
    const general = this.store.one<ChannelRow>("SELECT * FROM team_channels WHERE workspace_id = ? AND is_default = 1 AND archived_at IS NULL ORDER BY created_at LIMIT 1", workspaceId);
    if (general) this.system(general, me.sub, `exported the workspace's ${opts.includePrivate ? "public and private" : "public"} channel history`);
    return {
      format: "fabric-teams-export/1", exportedAt: this.clock().toISOString(), exportedBy: me.username,
      workspace: { id: ws.id, name: ws.name, slug: ws.slug, createdAt: ws.createdAt },
      includes: { publicChannels: true, privateChannels: !!opts.includePrivate, directMessages: false, fileContents: false },
      people, channels,
    };
  }

  // ---------- custom emoji ----------
  //
  // Workspace emoji are small images used as :name: in messages and reactions. Only raster images
  // (PNG, GIF, WebP, JPEG) are accepted, checked by their first bytes, so an emoji can never carry script.

  emojis(me: FabricIdentity, workspaceId: string): EmojiView[] {
    this.member(me, workspaceId);
    return this.store.all<{ name: string; size: number; createdBy: string; createdAt: string }>(
      "SELECT name, size, created_by, created_at FROM team_emoji WHERE workspace_id = ? ORDER BY name", workspaceId,
    ).map((e) => ({ name: e.name, size: e.size, createdAt: e.createdAt, createdBy: this.person(workspaceId, e.createdBy) }));
  }

  addEmoji(me: FabricIdentity, workspaceId: string, input: { name?: unknown; data?: unknown }): EmojiView {
    const mine = this.member(me, workspaceId);
    if (mine.role === "guest") throw fail(403, "guests cannot add emoji");
    const name = typeof input.name === "string" ? input.name.trim().toLowerCase().replace(/^:|:$/g, "") : "";
    if (!EMOJI_NAME.test(name)) throw fail(400, "emoji names use 1 to 40 lowercase letters, numbers, _ + or -");
    if (typeof input.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw fail(400, "data must be base64");
    const bytes = Buffer.from(input.data, "base64");
    if (bytes.length === 0) throw fail(400, "the image is empty");
    if (bytes.length > TEAM_LIMITS.emojiBytes) throw fail(413, "emoji images can be up to 128 KB");
    const mime = imageType(bytes);
    if (!mime) throw fail(400, "emoji must be a PNG, GIF, WebP or JPEG image");
    if (this.store.one("SELECT name FROM team_emoji WHERE workspace_id = ? AND name = ?", workspaceId, name)) throw fail(409, `:${name}: already exists`);
    if (this.store.count("SELECT COUNT(*) FROM team_emoji WHERE workspace_id = ?", workspaceId) >= TEAM_LIMITS.emojiPerWorkspace) throw fail(400, `a workspace can have up to ${TEAM_LIMITS.emojiPerWorkspace} custom emoji`);
    const createdAt = this.stamp();
    this.store.insert("team_emoji", {
      workspaceId, name, mime, size: bytes.length, createdBy: me.sub, createdAt,
      ciphertext: seal(bytes.toString("base64"), this.masterKey, emojiAad(workspaceId, name)),
    });
    this.publish(this.workspaceSubs(workspaceId), { type: "emoji", workspaceId, name, action: "added" });
    return { name, size: bytes.length, createdAt, createdBy: this.person(workspaceId, me.sub) };
  }

  /** The person who added an emoji, or an owner or admin, can remove it. Reactions using it stay as text. */
  removeEmoji(me: FabricIdentity, workspaceId: string, name: string): void {
    const mine = this.member(me, workspaceId);
    const row = this.store.one<{ createdBy: string }>("SELECT created_by FROM team_emoji WHERE workspace_id = ? AND name = ?", workspaceId, name);
    if (!row) throw fail(404, "not found");
    if (row.createdBy !== me.sub && !isAdmin(mine.role)) throw fail(403, "only the person who added it, or an owner or admin, can remove it");
    this.store.run("DELETE FROM team_emoji WHERE workspace_id = ? AND name = ?", workspaceId, name);
    this.publish(this.workspaceSubs(workspaceId), { type: "emoji", workspaceId, name, action: "removed" });
  }

  emojiImage(me: FabricIdentity, workspaceId: string, name: string): { mime: string; data: Buffer } {
    this.member(me, workspaceId);
    const row = this.store.one<{ mime: string; ciphertext: string }>("SELECT mime, ciphertext FROM team_emoji WHERE workspace_id = ? AND name = ?", workspaceId, name);
    if (!row) throw fail(404, "not found");
    return { mime: row.mime, data: Buffer.from(open(row.ciphertext, this.masterKey, emojiAad(workspaceId, name)), "base64") };
  }

  // ---------- polls ----------

  /** Post a poll. The question is the message text, so it is searchable and notifies like any message. */
  createPoll(me: FabricIdentity, channelId: string, input: { question?: unknown; options?: unknown; anonymous?: unknown; multiple?: unknown }): MessageView {
    const question = label(input.question, "question", 300);
    if (!Array.isArray(input.options)) throw fail(400, "options are required");
    const options = input.options.map((o) => (typeof o === "string" ? o.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "")).filter(Boolean);
    if (options.length < 2 || options.length > TEAM_LIMITS.pollOptions) throw fail(400, `a poll needs 2 to ${TEAM_LIMITS.pollOptions} options`);
    if (options.some((o) => o.length > TEAM_LIMITS.pollOption)) throw fail(400, `an option can be up to ${TEAM_LIMITS.pollOption} characters`);
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw fail(400, "each option must be different");
    const { channel } = this.writable(me, channelId);
    const id = randomUUID();
    const result = this.insertMessage(channel, me.sub, question, {
      id, parent: null, alsoInChannel: false, fileIds: [],
      extra: (now) => this.store.insert("team_polls", {
        messageId: id, channelId: channel.id, ciphertext: seal(JSON.stringify(options), this.key(channel), pollAad(channel.id, id)),
        anonymous: input.anonymous === true ? 1 : 0, multiple: input.multiple === true ? 1 : 0, createdAt: now,
      }),
    });
    return this.view(me, result.row);
  }

  /** Vote for option `choice` (0-based), or take the vote back. A single-choice poll moves the vote. */
  vote(me: FabricIdentity, messageId: string, choice: unknown, on?: boolean): MessageView {
    const row = this.message(messageId);
    const { channel } = this.writable(me, row.channelId);
    const poll = row.deletedAt ? null : this.store.one<PollRow>("SELECT * FROM team_polls WHERE message_id = ?", row.id);
    if (!poll) throw fail(404, "poll not found");
    if (poll.closedAt) throw fail(400, "this poll is closed");
    const count = this.pollOptions(channel, poll).length;
    if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= count) throw fail(400, "no such option");
    const has = !!this.store.one("SELECT choice FROM team_poll_votes WHERE message_id = ? AND sub = ? AND choice = ?", row.id, me.sub, choice);
    const want = on ?? !has;
    this.store.tx(() => {
      if (want && !has) {
        if (!poll.multiple) this.store.run("DELETE FROM team_poll_votes WHERE message_id = ? AND sub = ?", row.id, me.sub);
        this.store.insert("team_poll_votes", { messageId: row.id, sub: me.sub, choice, createdAt: this.stamp() });
      }
      if (!want && has) this.store.run("DELETE FROM team_poll_votes WHERE message_id = ? AND sub = ? AND choice = ?", row.id, me.sub, choice);
    });
    this.publish(this.channelSubs(channel.id), { type: "poll", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId });
    return this.view(me, row);
  }

  /** Close a poll so no one can vote. The person who asked, or an admin. */
  closePoll(me: FabricIdentity, messageId: string): MessageView {
    const row = this.message(messageId);
    const { channel, ws } = this.readable(me, row.channelId);
    const poll = row.deletedAt ? null : this.store.one<PollRow>("SELECT * FROM team_polls WHERE message_id = ?", row.id);
    if (!poll) throw fail(404, "poll not found");
    if (row.sender !== me.sub && !isAdmin(ws.role)) throw fail(403, "only the person who asked or an admin can close a poll");
    if (!poll.closedAt) {
      this.store.run("UPDATE team_polls SET closed_at = ? WHERE message_id = ?", this.stamp(), row.id);
      this.publish(this.channelSubs(channel.id), { type: "poll", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId });
    }
    return this.view(me, row);
  }

  // ---------- incoming webhooks ----------

  /**
   * Make an incoming webhook for a channel. The returned path holds a secret token that is shown
   * only once; the server keeps its SHA-256 hash. Messages it posts appear as the app, on behalf
   * of the person who made it, and stop working if that person leaves the channel.
   */
  createWebhook(me: FabricIdentity, channelId: string, input: { name?: unknown }): WebhookView & { path: string } {
    const { channel, ws } = this.writable(me, channelId);
    if (ws.role === "guest") throw fail(403, "guests cannot add apps");
    if (this.store.count("SELECT COUNT(*) FROM team_webhooks WHERE workspace_id = ?", channel.workspaceId) >= TEAM_LIMITS.webhooks) throw fail(400, "this workspace has too many webhooks");
    const name = label(input.name, "name", 60);
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const row: WebhookRow = { id, workspaceId: channel.workspaceId, channelId, name, tokenHash: hashToken(token), createdBy: me.sub, createdAt: this.stamp(), lastUsedAt: null };
    this.store.insert("team_webhooks", row);
    this.system(channel, me.sub, `added the incoming webhook “${name}”`);
    return { ...this.webhookView(me, row), path: `/api/team/hooks/${id}/${token}` };
  }

  /** Webhooks in a workspace: all of them for admins, your own for everyone else. */
  webhooks(me: FabricIdentity, workspaceId: string): WebhookView[] {
    const m = this.member(me, workspaceId);
    const rows = isAdmin(m.role)
      ? this.store.all<WebhookRow>("SELECT * FROM team_webhooks WHERE workspace_id = ? ORDER BY created_at", workspaceId)
      : this.store.all<WebhookRow>("SELECT * FROM team_webhooks WHERE workspace_id = ? AND created_by = ? ORDER BY created_at", workspaceId, me.sub);
    return rows.map((r) => this.webhookView(me, r));
  }

  deleteWebhook(me: FabricIdentity, id: string): void {
    const row = this.store.one<WebhookRow>("SELECT * FROM team_webhooks WHERE id = ?", uuid(id));
    if (!row) throw fail(404, "webhook not found");
    const m = this.member(me, row.workspaceId);
    if (row.createdBy !== me.sub && !isAdmin(m.role)) throw fail(403, "only the person who added it or an admin can remove a webhook");
    this.store.run("DELETE FROM team_webhooks WHERE id = ?", row.id);
  }

  /** Post through a webhook. No session: the token in the path is the credential. */
  postWebhook(id: string, token: string, input: { text?: unknown; threadId?: unknown }): { ok: true; messageId: string } {
    const row = UUID.test(id) ? this.store.one<WebhookRow>("SELECT * FROM team_webhooks WHERE id = ?", id.toLowerCase()) : null;
    const expected = row ? Buffer.from(row.tokenHash) : Buffer.alloc(43);
    const given = Buffer.from(hashToken(token));
    if (!row || given.length !== expected.length || !timingSafeEqual(given, expected)) throw fail(404, "webhook not found");
    const text = typeof input.text === "string" ? input.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "") : "";
    if (!text.trim()) throw fail(400, "text is required");
    if (text.length > TEAM_LIMITS.text) throw fail(400, "text is too long");
    const channel = this.channel(row.channelId);
    if (channel.archivedAt) throw fail(410, "the channel is archived");
    const owner = this.store.one<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? AND sub = ? AND deactivated_at IS NULL", row.workspaceId, row.createdBy);
    if (!owner || !this.channelMember(channel.id, row.createdBy)) throw fail(410, "the person who added this webhook is no longer in the channel");
    let parent: TeamMessageRow | null = null;
    if (typeof input.threadId === "string" && UUID.test(input.threadId)) {
      parent = this.store.one<TeamMessageRow>("SELECT * FROM team_messages WHERE id = ? AND channel_id = ? AND deleted_at IS NULL", input.threadId.toLowerCase(), channel.id);
      if (parent?.parentId) parent = this.message(parent.parentId);
    }
    const messageId = randomUUID();
    this.insertMessage(channel, row.createdBy, text, { id: messageId, parent, alsoInChannel: false, fileIds: [], app: { id: row.id, name: row.name } });
    this.store.run("UPDATE team_webhooks SET last_used_at = ? WHERE id = ?", this.clock().toISOString(), row.id);
    return { ok: true, messageId };
  }

  private webhookView(me: FabricIdentity, row: WebhookRow): WebhookView {
    return {
      id: row.id, name: row.name, channel: this.channelView(me, this.channel(row.channelId)),
      createdBy: this.person(row.workspaceId, row.createdBy), createdAt: row.createdAt, lastUsedAt: row.lastUsedAt,
    };
  }

  // ---------- internals ----------

  /** Whether someone may post in a channel: new messages, or replies in a thread. */
  private mayPost(channel: ChannelRow, sub: string, reply: boolean): boolean {
    if (channel.posting !== "admins") return true;
    if (reply && channel.threadReplies !== 0) return true;
    if (channel.createdBy === sub) return true;
    const member = this.store.one<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? AND sub = ?", channel.workspaceId, sub);
    return !!member && isAdmin(member.role);
  }

  private insertMessage(
    channel: ChannelRow, sender: string, text: string,
    opts: { id: string; parent: TeamMessageRow | null; alsoInChannel: boolean; fileIds: string[]; app?: { id: string; name: string }; extra?: (now: string) => void; sharedId?: string },
  ): { row: TeamMessageRow; notInChannel: string[] } {
    // Every user message, app post, scheduled message and poll goes through here, so this one check covers them all.
    if (!this.mayPost(channel, sender, !!opts.parent && !opts.alsoInChannel)) {
      throw fail(403, opts.parent && channel.threadReplies !== 0 ? "only admins can send replies to the channel here" : "only admins and the channel creator can post in this channel");
    }
    if (!opts.app) this.checkBroadcast(channel, sender, text);
    const now = this.stamp();
    const row: TeamMessageRow = {
      id: opts.id, channelId: channel.id, sender, ciphertext: seal(text, this.key(channel), messageAad(channel.id, opts.id)),
      parentId: opts.parent?.id ?? null, createdAt: now, editedAt: null, deletedAt: null, replyCount: 0, lastReplyAt: null,
      alsoInChannel: opts.alsoInChannel ? 1 : 0, kind: "user", appId: opts.app?.id ?? null, appName: opts.app?.name ?? null,
      sharedId: opts.sharedId ?? null,
    };
    const notInChannel = this.store.tx(() => {
      this.store.insert("team_messages", row);
      opts.extra?.(now);
      for (const f of opts.fileIds) this.store.run("UPDATE team_files SET message_id = ? WHERE id = ?", row.id, f);
      if (opts.parent) this.store.run("UPDATE team_messages SET reply_count = reply_count + 1, last_reply_at = ? WHERE id = ?", now, opts.parent.id);
      if (!opts.parent || opts.alsoInChannel) this.store.run("UPDATE team_channels SET last_message_at = ? WHERE id = ?", now, channel.id);
      this.store.run("UPDATE team_channel_members SET last_read_at = ? WHERE channel_id = ? AND sub = ? AND last_read_at < ?", now, channel.id, sender, now);
      return this.recordMentions(channel, sender, row.id, text, now);
    });
    const mentioned = this.store.all<{ sub: string }>("SELECT sub FROM team_mentions WHERE message_id = ?", row.id).map((m) => m.sub);
    this.publish(this.channelSubs(channel.id), {
      type: "message", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: row.parentId,
      sub: sender, mentioned, kind: channel.kind, alsoInChannel: opts.alsoInChannel,
    });
    if (opts.parent) {
      // Tell people following the thread, apart from the sender and anyone the reply already mentions.
      const members = new Set(this.channelSubs(channel.id));
      const followers = [...this.threadFollowers(opts.parent)].filter((s) => s !== sender && members.has(s) && !mentioned.includes(s));
      if (followers.length) this.publish(followers, { type: "thread-reply", workspaceId: channel.workspaceId, channelId: channel.id, messageId: row.id, parentId: opts.parent.id, sub: sender });
    }
    return { row, notInChannel };
  }

  /** Record who a message notifies. Returns usernames mentioned who are not in the channel. */
  private recordMentions(channel: ChannelRow, sender: string, messageId: string, text: string, at: string): string[] {
    const members = new Set(this.channelSubs(channel.id));
    const targets = new Set<string>();
    const outside = new Set<string>();
    if (channel.kind === "dm" || channel.kind === "group") for (const m of members) if (m !== sender) targets.add(m);
    for (const match of text.matchAll(MENTION)) {
      const handle = match[2]!.toLowerCase().replace(/[._-]+$/, "");
      if (handle === "channel" || handle === "everyone") {
        for (const m of members) if (m !== sender) targets.add(m);
        continue;
      }
      if (handle === "here") {
        for (const m of members) if (m !== sender && this.presence(this.store.one<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? AND sub = ?", channel.workspaceId, m)) === "active") targets.add(m);
        continue;
      }
      const user = this.store.one<{ sub: string }>(
        "SELECT u.sub FROM users u JOIN team_members m ON m.sub = u.sub WHERE m.workspace_id = ? AND u.username = ? AND m.deactivated_at IS NULL", channel.workspaceId, handle,
      );
      if (user) {
        if (members.has(user.sub)) targets.add(user.sub);
        else if (user.sub !== sender) outside.add(handle);
        continue;
      }
      const group = this.store.one<GroupRow>("SELECT * FROM team_groups WHERE workspace_id = ? AND handle = ?", channel.workspaceId, handle);
      if (group) for (const g of this.store.all<{ sub: string }>("SELECT sub FROM team_group_members WHERE group_id = ?", group.id)) if (members.has(g.sub)) targets.add(g.sub);
    }
    targets.delete(sender);
    for (const sub of targets) this.store.insert("team_mentions", { messageId, sub, channelId: channel.id, createdAt: at });
    return [...outside];
  }

  private system(channel: ChannelRow, actor: string, text: string): void {
    const id = randomUUID();
    const now = this.stamp();
    this.store.insert("team_messages", {
      id, channelId: channel.id, sender: actor, ciphertext: seal(text, this.key(channel), messageAad(channel.id, id)),
      parentId: null, createdAt: now, replyCount: 0, alsoInChannel: 0, kind: "system",
    });
    this.publish(this.channelSubs(channel.id), { type: "message", workspaceId: channel.workspaceId, channelId: channel.id, messageId: id, parentId: null, sub: actor, mentioned: [], kind: channel.kind });
  }

  private deliverReminder(workspaceId: string, sub: string, text: string, app?: { id: string; name: string }): string {
    const user = this.users.findUserBySub(sub);
    if (!user) throw new Error("no such user");
    const identity: FabricIdentity = { sub, issuer: user.issuer, username: user.username, email: user.email, name: user.name, expiresAt: 0 };
    const self = this.openConversation(identity, workspaceId, []);
    const channel = this.channel(self.id);
    const id = randomUUID();
    const now = this.stamp();
    this.store.tx(() => {
      this.store.insert("team_messages", {
        id, channelId: channel.id, sender: sub, ciphertext: seal(text, this.key(channel), messageAad(channel.id, id)),
        parentId: null, createdAt: now, replyCount: 0, alsoInChannel: 0, kind: app ? "user" : "system", appId: app?.id ?? null, appName: app?.name ?? null,
      });
      this.store.run("UPDATE team_channels SET last_message_at = ? WHERE id = ?", now, channel.id);
      this.store.insert("team_mentions", { messageId: id, sub, channelId: channel.id, createdAt: now });
    });
    this.publish([sub], { type: "message", workspaceId, channelId: channel.id, messageId: id, parentId: null, sub, mentioned: [sub], kind: "dm", reminder: true });
    return id;
  }

  private newChannel(workspaceId: string, kind: ChannelKind, name: string | null, by: string, now: string, extra: { topic?: string; purpose?: string; dmKey?: string; isDefault?: number } = {}): ChannelRow {
    const id = randomUUID();
    const row: ChannelRow = {
      id, workspaceId, kind, name, topic: extra.topic ?? "", purpose: extra.purpose ?? "",
      sealedKey: seal(randomKey().toString("base64"), this.masterKey, channelKeyAad(id)), createdBy: by, createdAt: now,
      archivedAt: null, dmKey: extra.dmKey ?? null, isDefault: extra.isDefault ?? 0, lastMessageAt: null,
    };
    this.store.insert("team_channels", row);
    return row;
  }

  private addChannelMember(channelId: string, sub: string, now: string): void {
    this.store.run(
      "INSERT INTO team_channel_members (channel_id, sub, last_read_at, muted, starred, joined_at) VALUES (?, ?, ?, 0, 0, ?) ON CONFLICT DO NOTHING",
      channelId, sub, now, now,
    );
  }

  private key(channel: ChannelRow): Buffer {
    let key = this.keys.get(channel.id);
    if (!key) {
      key = Buffer.from(open(channel.sealedKey, this.masterKey, channelKeyAad(channel.id)), "base64");
      this.keys.set(channel.id, key);
    }
    return key;
  }

  private stamp(): string {
    let t = this.clock().getTime();
    if (t <= this.lastStamp) t = this.lastStamp + 1;
    this.lastStamp = t;
    return new Date(t).toISOString();
  }

  private future(value: unknown, name: string): string {
    const iso = isoOf(value, name);
    if (Date.parse(iso) <= this.clock().getTime()) throw fail(400, `${name} must be in the future`);
    if (Date.parse(iso) > this.clock().getTime() + 366 * 86_400_000) throw fail(400, `${name} must be within a year`);
    return iso;
  }

  private workspace(id: string): WorkspaceRow {
    const row = this.store.one<WorkspaceRow>("SELECT * FROM team_workspaces WHERE id = ?", uuid(id));
    if (!row) throw fail(404, "not found");
    return row;
  }

  private member(me: FabricIdentity, workspaceId: string): MemberRow {
    const row = this.store.one<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? AND sub = ?", uuid(workspaceId), me.sub);
    if (!row || row.deactivatedAt) throw fail(404, "not found");
    return row;
  }

  private admin(me: FabricIdentity, workspaceId: string): MemberRow {
    const row = this.member(me, workspaceId);
    if (!isAdmin(row.role)) throw fail(403, "only an owner or admin can do that");
    return row;
  }

  private memberByUsername(workspaceId: string, username: string): MemberRow {
    const handle = String(username ?? "").trim().replace(/^@/, "").toLowerCase();
    const row = this.store.one<MemberRow>(
      "SELECT m.* FROM team_members m JOIN users u ON u.sub = m.sub WHERE m.workspace_id = ? AND u.username = ? AND m.deactivated_at IS NULL", workspaceId, handle,
    );
    if (!row) throw fail(404, `@${handle} is not in this workspace`);
    return row;
  }

  private membersByUsernames(workspaceId: string, names: string[]): MemberRow[] {
    const seen = new Map<string, MemberRow>();
    for (const n of names) {
      const m = this.memberByUsername(workspaceId, n);
      seen.set(m.sub, m);
    }
    return [...seen.values()];
  }

  private channel(id: string): ChannelRow {
    const row = this.store.one<ChannelRow>("SELECT * FROM team_channels WHERE id = ?", uuid(id));
    if (!row) throw fail(404, "not found");
    return row;
  }

  private channelMember(channelId: string, sub: string): ChannelMemberRow | null {
    return this.store.one<ChannelMemberRow>("SELECT * FROM team_channel_members WHERE channel_id = ? AND sub = ?", channelId, sub);
  }

  private canRead(me: FabricIdentity, channelId: string): boolean {
    try {
      this.readable(me, channelId);
      return true;
    } catch {
      return false;
    }
  }

  /** Workspace members can read public channels (guests only their own); everything else needs membership. */
  private readable(me: FabricIdentity, channelId: string): { channel: ChannelRow; ws: MemberRow } {
    const channel = this.channel(channelId);
    const ws = this.member(me, channel.workspaceId);
    if ((channel.kind !== "public" || ws.role === "guest") && !this.channelMember(channel.id, me.sub)) throw fail(404, "not found");
    return { channel, ws };
  }

  private writable(me: FabricIdentity, channelId: string): { channel: ChannelRow; ws: MemberRow } {
    const r = this.readable(me, channelId);
    if (r.channel.archivedAt) throw fail(400, "this channel is archived");
    if (!this.channelMember(channelId, me.sub)) throw fail(403, "join the channel first");
    return r;
  }

  private message(id: string): TeamMessageRow {
    const row = this.store.one<TeamMessageRow>("SELECT * FROM team_messages WHERE id = ?", uuid(id));
    if (!row) throw fail(404, "not found");
    return row;
  }

  private channelSubs(channelId: string): string[] {
    return this.store.all<{ sub: string }>("SELECT sub FROM team_channel_members WHERE channel_id = ?", channelId).map((r) => r.sub);
  }

  private workspaceSubs(workspaceId: string): string[] {
    return this.store.all<{ sub: string }>("SELECT sub FROM team_members WHERE workspace_id = ? AND deactivated_at IS NULL", workspaceId).map((r) => r.sub);
  }

  private uniqueSlug(name: string): string {
    const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "workspace";
    let slug = base;
    for (let i = 2; this.store.one("SELECT id FROM team_workspaces WHERE slug = ?", slug); i++) slug = `${base}-${i}`;
    return slug;
  }

  private username(sub: string): string {
    return this.users.findUserBySub(sub)?.username ?? "unknown";
  }

  private presence(m: MemberRow | null): "active" | "away" {
    if (!m || m.away) return "away";
    if ((this.connected.get(m.sub) ?? 0) > 0) return "active";
    const last = this.lastSeen.get(m.sub);
    return last !== undefined && this.clock().getTime() - last < TEAM_LIMITS.activeWindowMs ? "active" : "away";
  }

  private person(workspaceId: string, sub: string): PersonView {
    const m = this.store.one<MemberRow>("SELECT * FROM team_members WHERE workspace_id = ? AND sub = ?", workspaceId, sub);
    if (m) return this.personFromMember(m);
    const user = this.users.findUserBySub(sub);
    return {
      sub, username: user?.username ?? "unknown", name: user?.name ?? null, displayName: user?.name || user?.username || "unknown", title: null, pronouns: null, timeZone: null, role: "guest",
      statusEmoji: null, statusText: null, statusUntil: null, presence: "away", dnd: false, dndUntil: null, quietHours: false, deactivated: true,
    };
  }

  private personFromMember(m: MemberRow): PersonView {
    const user: UserRow | null = this.users.findUserBySub(m.sub);
    const now = this.clock().toISOString();
    const statusLive = !m.statusUntil || m.statusUntil > now;
    const paused = !!m.dndUntil && m.dndUntil > now;
    const quiet = quietUntil(parseSchedule(m.notifySchedule), this.clock());
    const dnd = paused || !!quiet;
    // When both apply, notifications resume at the later of the two.
    const until = !dnd ? null : !quiet ? m.dndUntil : !paused ? quiet : (quiet > m.dndUntil! ? quiet : m.dndUntil);
    return {
      sub: m.sub,
      username: user?.username ?? "unknown",
      name: user?.name ?? null,
      displayName: m.displayName || user?.name || user?.username || "unknown",
      title: m.title,
      pronouns: m.pronouns ?? null,
      timeZone: m.timeZone || parseSchedule(m.notifySchedule)?.timeZone || null,
      role: m.role,
      statusEmoji: statusLive ? m.statusEmoji : null,
      statusText: statusLive ? m.statusText : null,
      statusUntil: statusLive ? m.statusUntil : null,
      presence: this.presence(m),
      dnd,
      dndUntil: until,
      quietHours: !!quiet,
      deactivated: !!m.deactivatedAt,
    };
  }

  private workspaceView(me: FabricIdentity, w: WorkspaceRow): WorkspaceView {
    const role = this.store.one<{ role: Role }>("SELECT role FROM team_members WHERE workspace_id = ? AND sub = ?", w.id, me.sub)?.role ?? "member";
    return {
      id: w.id, name: w.name, slug: w.slug, inviteCode: role === "guest" ? "" : w.inviteCode, role, createdAt: w.createdAt,
      retentionDays: w.retentionDays ?? null,
      broadcast: w.broadcast === "admins" ? "admins" : "everyone",
      memberCount: this.store.count("SELECT COUNT(*) FROM team_members WHERE workspace_id = ? AND deactivated_at IS NULL", w.id),
    };
  }

  private channelView(me: FabricIdentity, c: ChannelRow, withPeople = false): ChannelView {
    const mine = this.channelMember(c.id, me.sub);
    const subs = this.channelSubs(c.id);
    const lastRead = mine?.lastReadAt ?? null;
    const unread = mine ? this.store.count(
      `SELECT COUNT(*) FROM team_messages WHERE channel_id = ? AND (parent_id IS NULL OR also_in_channel = 1)
       AND deleted_at IS NULL AND sender <> ? AND created_at > ?`, c.id, me.sub, mine.lastReadAt,
    ) : 0;
    const mentions = mine ? this.store.count("SELECT COUNT(*) FROM team_mentions WHERE channel_id = ? AND sub = ? AND created_at > ?", c.id, me.sub, mine.lastReadAt) : 0;
    const others = subs.filter((s) => s !== me.sub);
    const name = c.kind === "dm" || c.kind === "group"
      ? (others.length ? others.map((s) => this.person(c.workspaceId, s).displayName).join(", ") : `${this.person(c.workspaceId, me.sub).displayName} (you)`)
      : c.name ?? "";
    return {
      id: c.id, workspaceId: c.workspaceId, kind: c.kind, name, topic: c.topic, purpose: c.purpose, createdBy: c.createdBy, createdAt: c.createdAt,
      archived: !!c.archivedAt, isDefault: !!c.isDefault, memberCount: subs.length, member: !!mine, muted: !!mine?.muted, starred: !!mine?.starred,
      sectionId: mine?.sectionId ?? null,
      notify: mine?.notify ?? null,
      posting: c.posting === "admins" ? "admins" : "everyone", threadReplies: c.threadReplies !== 0,
      canPost: !!mine && !c.archivedAt && this.mayPost(c, me.sub, false), canReply: !!mine && !c.archivedAt && this.mayPost(c, me.sub, true),
      unread, mentions, lastReadAt: lastRead, lastMessageAt: c.lastMessageAt,
      huddle: this.huddles.has(c.id) ? { people: this.huddles.get(c.id)!.people.size, startedAt: this.huddles.get(c.id)!.startedAt } : null,
      ...(withPeople || c.kind === "dm" || c.kind === "group" ? { people: (c.kind === "dm" || c.kind === "group" ? others : subs).slice(0, 50).map((s) => this.person(c.workspaceId, s)) } : {}),
    };
  }

  private reactions(me: FabricIdentity, messageId: string): ReactionView[] {
    const grouped = new Map<string, string[]>();
    for (const r of this.store.all<{ emoji: string; sub: string }>("SELECT emoji, sub FROM team_reactions WHERE message_id = ? ORDER BY created_at", messageId)) {
      const list = grouped.get(r.emoji) ?? [];
      list.push(r.sub);
      grouped.set(r.emoji, list);
    }
    return [...grouped].map(([emoji, subs]) => ({ emoji, count: subs.length, subs, mine: subs.includes(me.sub) }));
  }

  private view(me: FabricIdentity, row: TeamMessageRow, plaintext?: string): MessageView {
    const channel = this.channel(row.channelId);
    let text = plaintext ?? "";
    let unreadable = false;
    if (plaintext === undefined && !row.deletedAt) {
      try {
        text = open(row.ciphertext, this.key(channel), messageAad(channel.id, row.id));
      } catch {
        unreadable = true;
      }
    }
    return {
      id: row.id,
      channelId: row.channelId,
      workspaceId: channel.workspaceId,
      parentId: row.parentId,
      sender: this.person(channel.workspaceId, row.sender),
      text: row.deletedAt ? "" : text,
      kind: row.kind,
      createdAt: row.createdAt,
      editedAt: row.editedAt,
      deleted: !!row.deletedAt,
      unreadable,
      replyCount: row.replyCount,
      lastReplyAt: row.lastReplyAt,
      replyUsers: row.replyCount ? this.store.all<{ sender: string }>("SELECT sender FROM team_messages WHERE parent_id = ? AND deleted_at IS NULL GROUP BY sender ORDER BY MIN(created_at) LIMIT 5", row.id).map((r) => r.sender) : [],
      alsoInChannel: !!row.alsoInChannel,
      reactions: this.reactions(me, row.id),
      pinned: !!this.store.one("SELECT message_id FROM team_pins WHERE message_id = ?", row.id),
      saved: !!this.store.one("SELECT message_id FROM team_saved WHERE message_id = ? AND sub = ?", row.id, me.sub),
      files: this.store.all<FileRow>("SELECT * FROM team_files WHERE message_id = ? ORDER BY created_at", row.id).map(fileView),
      mentions: this.store.all<{ sub: string }>("SELECT sub FROM team_mentions WHERE message_id = ?", row.id).map((m) => m.sub),
      poll: row.deletedAt ? null : this.pollView(me, channel, row.id),
      app: row.appId ? { id: row.appId, name: row.appName ?? "App" } : null,
      shared: row.sharedId && !row.deletedAt ? this.sharedView(me, row.sharedId) : null,
    };
  }

  private sharedView(me: FabricIdentity, id: string): SharedView | null {
    const row = this.store.one<TeamMessageRow>("SELECT * FROM team_messages WHERE id = ?", id);
    if (!row || row.deletedAt) return null;
    if (!this.canRead(me, row.channelId)) return { available: false };
    const channel = this.channel(row.channelId);
    let text: string;
    try {
      text = open(row.ciphertext, this.key(channel), messageAad(channel.id, row.id));
    } catch {
      return { available: false };
    }
    return {
      available: true, id: row.id, channelId: channel.id, channelName: channel.name, channelKind: channel.kind,
      sender: this.person(channel.workspaceId, row.sender), text, createdAt: row.createdAt,
      files: this.store.all<FileRow>("SELECT * FROM team_files WHERE message_id = ? ORDER BY created_at", row.id).map(fileView),
    };
  }

  private pollView(me: FabricIdentity, channel: ChannelRow, messageId: string): PollView | null {
    const poll = this.store.one<PollRow>("SELECT * FROM team_polls WHERE message_id = ?", messageId);
    if (!poll) return null;
    let texts: string[];
    try {
      texts = this.pollOptions(channel, poll);
    } catch {
      return null;
    }
    const votes = this.store.all<{ sub: string; choice: number }>("SELECT sub, choice FROM team_poll_votes WHERE message_id = ? ORDER BY created_at", messageId);
    return {
      options: texts.map((text, i) => {
        const subs = votes.filter((v) => v.choice === i).map((v) => v.sub);
        return {
          text, count: subs.length, mine: subs.includes(me.sub),
          voters: poll.anonymous ? [] : subs.slice(0, 50).map((s) => this.person(channel.workspaceId, s).displayName),
        };
      }),
      anonymous: !!poll.anonymous,
      multiple: !!poll.multiple,
      closed: !!poll.closedAt,
      voters: new Set(votes.map((v) => v.sub)).size,
    };
  }

  private pollOptions(channel: ChannelRow, poll: PollRow): string[] {
    const parsed: unknown = JSON.parse(open(poll.ciphertext, this.key(channel), pollAad(channel.id, poll.messageId)));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  }

  private scheduledView(me: FabricIdentity, row: ScheduledRow): ScheduledView {
    const channel = this.channel(row.channelId);
    return { id: row.id, channel: this.channelView(me, channel), parentId: row.parentId, sendAt: row.sendAt, createdAt: row.createdAt, text: open(row.ciphertext, this.key(channel), messageAad(channel.id, row.id)) };
  }

  private reminderView(row: ReminderRow): ReminderView {
    return { id: row.id, text: open(row.sealedText, this.masterKey, reminderAad(row.id)), remindAt: row.remindAt, done: !!row.done, fired: !!row.firedAt, messageId: row.messageId, createdAt: row.createdAt };
  }
}

export interface WorkflowView {
  id: string; channelId: string; kind: "welcome" | "recurring"; name: string; text: string;
  every: WorkflowEvery | null; at: string | null; weekday: number | null; tzOffset: number;
  nextRunAt: string | null; paused: boolean; createdBy: PersonView; createdAt: string; lastRunAt: string | null;
}
export interface ExportedMessage {
  id: string; user: string; app: string | null; kind: "user" | "system"; text: string | null; ts: string; edited: string | null;
  threadParent: string | null; replyCount: number; alsoInChannel: boolean;
  reactions: { emoji: string; users: string[] }[];
  files: { id: string; name: string; mime: string; size: number }[];
  pinned: boolean;
  poll: { anonymous: boolean; multiple: boolean; closed: boolean; options: { text: string; votes: number; voters?: string[] }[] } | null;
}
export interface WorkspaceExport {
  format: "fabric-teams-export/1"; exportedAt: string; exportedBy: string;
  workspace: { id: string; name: string; slug: string; createdAt: string };
  includes: { publicChannels: boolean; privateChannels: boolean; directMessages: boolean; fileContents: boolean };
  people: { username: string; displayName: string; title: string | null; role: Role; joinedAt: string; deactivated: boolean }[];
  channels: {
    id: string; name: string; kind: "public" | "private"; topic: string; purpose: string; createdBy: string; createdAt: string;
    archived: boolean; isDefault: boolean; members: string[]; messages: ExportedMessage[];
  }[];
}
export interface WebhookView { id: string; name: string; channel: ChannelView; createdBy: PersonView; createdAt: string; lastUsedAt: string | null }
export interface ChannelInsights {
  channelId: string; days: number; from: string; to: string;
  /** Messages people sent, including thread replies; `replies` and `fromApps` are parts of it. */
  messages: number; replies: number; fromApps: number;
  /** People who sent at least one message; current members; members who joined in the period. */
  activePeople: number; members: number; joined: number;
  perDay: { date: string; messages: number }[];
  topPeople: { person: PersonView; messages: number }[];
}
/** Days are 0 (Sunday) to 6; `from` and `to` are minutes after local midnight, `from` before `to`. */
/** A profile time zone: an IANA name such as Europe/Moscow, or empty / null to clear it. */
function validZone(input: unknown): string | null {
  if (input === null || input === "") return null;
  if (typeof input !== "string" || input.length > 64) throw fail(400, "timeZone must be a time zone like Europe/Moscow");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: input });
  } catch {
    throw fail(400, "timeZone must be a time zone like Europe/Moscow");
  }
  return input;
}

export interface NotifySchedule { days: number[]; from: number; to: number; timeZone: string }

function validSchedule(input: unknown): NotifySchedule {
  if (!input || typeof input !== "object") throw fail(400, "schedule must be an object or null");
  const s = input as Record<string, unknown>;
  const days = Array.isArray(s.days) ? [...new Set(s.days)].sort() : null;
  if (!days || days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) throw fail(400, "days must be a list of 0 (Sunday) to 6");
  const minute = (v: unknown, name: string) => {
    if (typeof v === "string") {
      const m = /^(\d{1,2}):(\d{2})$/.exec(v);
      if (m && Number(m[1]) <= 24 && Number(m[2]) < 60) v = Number(m[1]) * 60 + Number(m[2]);
    }
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 1440) throw fail(400, `${name} must be a time like 09:00`);
    return v as number;
  };
  const from = minute(s.from, "from");
  const to = minute(s.to, "to");
  if (from >= to) throw fail(400, "from must be before to");
  const timeZone = typeof s.timeZone === "string" ? s.timeZone : "";
  try {
    if (!timeZone) throw new RangeError();
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw fail(400, "timeZone must be a time zone like Europe/Moscow");
  }
  return { days: days as number[], from, to, timeZone };
}

function parseSchedule(json: string | null | undefined): NotifySchedule | null {
  if (!json) return null;
  try {
    return validSchedule(JSON.parse(json));
  } catch {
    return null;
  }
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** If `at` falls outside the schedule, when notifications start again; otherwise null. */
export function quietUntil(schedule: NotifySchedule | null, at: Date): string | null {
  if (!schedule) return null;
  let format = zoneFormats.get(schedule.timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone: schedule.timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    zoneFormats.set(schedule.timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
  const weekday = WEEKDAYS.indexOf(parts.weekday!);
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  if (schedule.days.includes(weekday) && minute >= schedule.from && minute < schedule.to) return null;
  if (!schedule.days.length) return null; // no working days: treat as no schedule rather than never notifying
  // The next start of a working window. Ignores a clock change in between, which moves it by at most an hour.
  for (let d = 0; d <= 7; d++) {
    if (!schedule.days.includes((weekday + d) % 7)) continue;
    if (d === 0 && minute >= schedule.from) continue;
    const start = new Date(at.getTime() - at.getUTCSeconds() * 1000 - at.getUTCMilliseconds() + (d * 1440 + schedule.from - minute) * 60_000);
    return start.toISOString();
  }
  return null;
}

export interface DraftView { channel: ChannelView; text: string; updatedAt: string }
interface DraftRow { sub: string; channelId: string; ciphertext: string; updatedAt: string }
export interface ScheduledView { id: string; channel: ChannelView; parentId: string | null; sendAt: string; createdAt: string; text: string }
export interface ReminderView { id: string; text: string; remindAt: string; done: boolean; fired: boolean; messageId: string | null; createdAt: string }

const HELP = [
  "/me text · /shrug [text] · /topic text · /purpose text · /rename name",
  "/invite @a @b · /kick @a · /join #channel · /leave · /archive · /who",
  "/dm @person message · /remind me to [what] in 10m | at 15:00 | tomorrow",
  "/status :emoji: text | clear · /away · /active · /dnd 30m | off · /mute · /unmute",
  '/poll "Question" "Option" "Option" [--anonymous] [--multiple]',
].join("\n");

function isAdmin(role: Role): boolean {
  return role === "owner" || role === "admin";
}

function uuid(value: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw fail(404, "not found");
  return value.toLowerCase();
}

function label(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw fail(400, `${name} is required`);
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!clean) throw fail(400, `${name} is required`);
  if (clean.length > max) throw fail(400, `${name} can be up to ${max} characters`);
  return clean;
}

function optional(value: unknown, name: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw fail(400, `${name} must be text`);
  const clean = value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim();
  if (clean.length > max) throw fail(400, `${name} can be up to ${max} characters`);
  return clean || null;
}

export function channelName(value: unknown): string {
  if (typeof value !== "string") throw fail(400, "channel name is required");
  const name = value.trim().replace(/^#/, "").toLowerCase().replace(/\s+/g, "-");
  if (!CHANNEL_NAME.test(name)) throw fail(400, "channel names use lowercase letters, numbers, hyphens and underscores (up to 80)");
  return name;
}

function usernames(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : null;
  if (!list) throw fail(400, "members must be a list of usernames");
  if (list.length > 100) throw fail(400, "too many people at once");
  return list.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim().replace(/^@/, "").toLowerCase());
}

/** A reaction or status emoji: an emoji character sequence or a :short_code:. */
export function emojiOf(value: unknown): string {
  if (typeof value !== "string") throw fail(400, "emoji is required");
  const e = value.trim();
  if (/^:[a-z0-9_+-]{1,40}:$/i.test(e)) return e.toLowerCase();
  if (e.length === 0 || e.length > 16 || /[\s<>"'`&a-z0-9]/i.test(e)) throw fail(400, "emoji is invalid");
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|[©®‼-㊙]/u.test(e)) throw fail(400, "emoji is invalid");
  return e;
}

function fileName(value: unknown): string {
  const name = label(value, "file name", 200).replace(/[\\/]/g, "_");
  return name;
}

function httpUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 2000) throw fail(400, "url is invalid");
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw fail(400, "url is invalid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw fail(400, "url must be http or https");
  return url.href;
}

function isoOf(value: unknown, name: string): string {
  const t = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(t)) throw fail(400, `${name} must be a date`);
  return new Date(t).toISOString();
}

function fileView(f: FileRow): FileView {
  return { id: f.id, name: f.name, mime: f.mime, size: f.size, createdAt: f.createdAt, channelId: f.channelId, uploader: f.uploader };
}

function channelLabel(c: ChannelRow): string {
  return c.kind === "public" || c.kind === "private" ? `#${c.name}` : "a conversation";
}

function inviteCode(): string {
  return randomBytes(16).toString("base64url");
}

function channelKeyAad(id: string): string { return `fabric-team-channel-key:${id}`; }
function messageAad(channelId: string, id: string): string { return `fabric-team-message:${channelId}:${id}`; }
function fileAad(channelId: string, id: string): string { return `fabric-team-file:${channelId}:${id}`; }
function canvasAad(channelId: string): string { return `fabric-team-canvas:${channelId}`; }
function reminderAad(id: string): string { return `fabric-team-reminder:${id}`; }
function hashToken(token: string): string { return createHash("sha256").update(token).digest("base64url"); }
/** FABRIC_ICE_SERVERS: a JSON list of { urls, username?, credential? } with stun:, stuns:, turn: or turns: URLs. */
export function parseIceServers(text: string | undefined): IceServer[] {
  if (!text || !text.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("FABRIC_ICE_SERVERS must be a JSON list");
  }
  if (!Array.isArray(parsed)) throw new Error("FABRIC_ICE_SERVERS must be a JSON list");
  return parsed.map((entry, i) => {
    const e = entry as Record<string, unknown>;
    const urls = typeof e?.urls === "string" ? [e.urls] : Array.isArray(e?.urls) ? e.urls : [];
    if (urls.length === 0 || !urls.every((u) => typeof u === "string" && /^(stuns?|turns?):[^\s]+$/i.test(u))) throw new Error(`FABRIC_ICE_SERVERS entry ${i + 1} needs stun:, stuns:, turn: or turns: urls`);
    const out: IceServer = { urls: typeof e.urls === "string" ? e.urls : (urls as string[]) };
    if (typeof e.username === "string") out.username = e.username;
    if (typeof e.credential === "string") out.credential = e.credential;
    return out;
  });
}

function workflowAad(channelId: string, id: string): string { return `fabric-team-workflow:${channelId}:${id}`; }

/** The next time a recurring workflow runs after `from`: at `atMinute` past local midnight, local time = UTC + tzOffset minutes. */
export function nextRun(every: WorkflowEvery, atMinute: number, weekday: number | null, tzOffset: number, from: Date): string {
  const local = from.getTime() + tzOffset * 60_000;
  const day = new Date(local);
  const base = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 0, atMinute);
  for (let i = 0; i < 9; i += 1) {
    const at = base + i * 86_400_000;
    if (at <= local) continue;
    const wd = new Date(at).getUTCDay();
    if (every === "weekday" && (wd === 0 || wd === 6)) continue;
    if (every === "week" && wd !== (weekday ?? 1)) continue;
    return new Date(at - tzOffset * 60_000).toISOString();
  }
  throw new Error("no next run");
}

function pollAad(channelId: string, id: string): string { return `fabric-team-poll:${channelId}:${id}`; }
function emojiAad(workspaceId: string, name: string): string { return `fabric-team-emoji:${workspaceId}:${name}`; }

export interface EmojiView { name: string; size: number; createdAt: string; createdBy: PersonView }
export const EMOJI_NAME = /^[a-z0-9_+-]{1,40}$/;

/** The image type from a file's first bytes, or null if it is not a PNG, GIF, WebP or JPEG. */
export function imageType(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

function taskAad(channelId: string, id: string): string { return `fabric-team-task:${channelId}:${id}`; }

export interface TaskView {
  id: string; channelId: string; channelName: string | null; channelKind: ChannelKind; title: string; notes: string;
  assignee: PersonView | null; due: string | null; done: boolean; doneAt: string | null; doneBy: PersonView | null;
  createdBy: PersonView; createdAt: string; updatedAt: string;
}

function taskNotes(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw fail(400, "notes must be text");
  if (value.length > TEAM_LIMITS.taskNotes) throw fail(400, "notes are too long");
  return value;
}

/** A due date as YYYY-MM-DD. */
export function dueDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw fail(400, "due must be a date like 2026-12-31");
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw fail(400, "due must be a real date");
  return value;
}

function draftAad(channelId: string, sub: string): string { return `fabric-team-draft:${channelId}:${sub}`; }
function keywordsAad(workspaceId: string, sub: string): string { return `fabric-team-keywords:${workspaceId}:${sub}`; }

/** "10m", "2 hours", "1d" → milliseconds. */
export function duration(text: string): number | null {
  const m = /^(\d{1,4})\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase()[0];
  const ms = unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : unit === "d" ? 86_400_000 : 604_800_000;
  return n > 0 ? n * ms : null;
}

/**
 * "/remind me to call Sam in 10 minutes", "/remind me stand-up at 9:30", "/remind me pay rent tomorrow".
 * `tzOffset` is minutes east of UTC, so "at 15:00" means the person's local 15:00.
 */
export function parseReminder(input: string, now: Date, tzOffset = 0): { text: string; at: string } | null {
  let rest = input.trim();
  if (!/^me\b/i.test(rest)) return null;
  rest = rest.replace(/^me\s+/i, "");
  let at: Date | null = null;
  let m = /\s+in\s+(\d{1,4}\s*[a-z]+)$/i.exec(rest);
  if (m) {
    const ms = duration(m[1]!);
    if (ms) at = new Date(now.getTime() + ms);
  }
  if (!at && (m = /\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(rest))) {
    let hour = Number(m[1]);
    const minute = Number(m[2] ?? 0);
    const ampm = m[3]?.toLowerCase();
    if (ampm === "pm" && hour < 12) hour += 12;
    if (ampm === "am" && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) return null;
    const local = new Date(now.getTime() + tzOffset * 60_000);
    local.setUTCHours(hour, minute, 0, 0);
    let t = local.getTime() - tzOffset * 60_000;
    if (t <= now.getTime()) t += 86_400_000;
    at = new Date(t);
  }
  if (!at && (m = /\s+tomorrow$/i.exec(rest))) {
    const local = new Date(now.getTime() + tzOffset * 60_000 + 86_400_000);
    local.setUTCHours(9, 0, 0, 0);
    at = new Date(local.getTime() - tzOffset * 60_000);
  }
  if (!at || !m) return null;
  const text = rest.slice(0, m.index).replace(/^to\s+/i, "").trim();
  if (!text) return null;
  return { text, at: at.toISOString() };
}

interface Query {
  terms: string[];
  inChannel?: string;
  inPerson?: string;
  from?: string;
  before?: string;
  after?: string;
  has: Set<string>;
  is: Set<string>;
}

export function parseQuery(input: string): Query {
  const q: Query = { terms: [], has: new Set(), is: new Set() };
  const tokens = String(input ?? "").slice(0, 500).match(/"[^"]*"|\S+/g) ?? [];
  for (const raw of tokens) {
    const token = raw.toLowerCase();
    const m = /^(in|from|has|is|before|after|during|on):(.+)$/.exec(token);
    if (!m) {
      const term = token.replace(/^"|"$/g, "").trim();
      if (term) q.terms.push(term);
      continue;
    }
    const [, key, value] = m as unknown as [string, string, string];
    if (key === "in") {
      if (value.startsWith("@")) q.inPerson = value.slice(1);
      else q.inChannel = value.replace(/^#/, "");
    } else if (key === "from") q.from = value.replace(/^@/, "");
    else if (key === "has") q.has.add(value.replace(/s$/, ""));
    else if (key === "is") q.is.add(value);
    else {
      const t = Date.parse(value);
      if (!Number.isFinite(t)) continue;
      const day = new Date(t).toISOString();
      const next = new Date(t + 86_400_000).toISOString();
      if (key === "before") q.before = day;
      if (key === "after") q.after = next;
      if (key === "during" || key === "on") {
        q.after = day;
        q.before = next;
      }
    }
  }
  return q;
}
