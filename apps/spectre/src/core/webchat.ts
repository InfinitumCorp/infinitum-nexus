/**
 * Web chat: a "Chat with us" page for the business's website. A visitor leaves their name, an
 * email or phone and a message; it arrives in Conversations as an inbound chat message on their
 * contact (found by email/phone, or created). The team answers by email or SMS from the thread,
 * and the page says so: it isn't a live chat. Opted-out people are never re-added.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SpectreCRM } from "./crm.ts";
import { SpectreError } from "./crm.ts";
import type { Contact } from "./model.ts";
import type { Message } from "./growth-model.ts";
import { normalizeTags } from "./contacts-plus.ts";
import { findContact } from "./forms.ts";

export interface ChatSettings {
  /** The workspace id doubles as the key: one widget per workspace. */
  id: string;
  workspace: string;
  enabled: boolean;
  /** Public id in the widget address; changing it turns old links off. */
  key: string;
  title: string;
  greeting: string;
  /** Tags added to people who write in. */
  tags: string[];
  updatedAt: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY = /^[A-Za-z0-9_-]{12,40}$/;
export const CHAT_LIMITS = { message: 2000 };

const newKey = () => randomBytes(12).toString("base64url");

export function chatSettings(crm: SpectreCRM, ws: string): ChatSettings {
  return crm.store.chatSettings.get(ws) ?? { id: ws, workspace: ws, enabled: false, key: "", title: "Chat with us", greeting: "Hi! Leave a message and we'll get back to you by email or text.", tags: [], updatedAt: "" };
}

export async function saveChatSettings(crm: SpectreCRM, ws: string, actor: string, raw: Record<string, unknown>) {
  const cur = chatSettings(crm, ws);
  const s: ChatSettings = {
    ...cur,
    enabled: raw.enabled === undefined ? cur.enabled : Boolean(raw.enabled),
    title: raw.title === undefined ? cur.title : String(raw.title).trim().slice(0, 60) || "Chat with us",
    greeting: raw.greeting === undefined ? cur.greeting : String(raw.greeting).trim().slice(0, 300),
    tags: raw.tags === undefined ? cur.tags : normalizeTags(raw.tags),
    key: !cur.key || raw.newKey ? newKey() : cur.key,
    updatedAt: crm.now().toISOString(),
  };
  crm.store.chatSettings.set(ws, s);
  await crm.record(actor, `chat:${ws}`, { event: "chat.settings", enabled: s.enabled, newKey: Boolean(raw.newKey) });
  return s;
}

function byKey(crm: SpectreCRM, key: string) {
  if (!KEY.test(key)) throw new SpectreError("not_found", "This chat isn't available");
  const s = [...crm.store.chatSettings.values()].find((x) => x.key === key);
  if (!s || !s.enabled) throw new SpectreError("not_found", "This chat isn't available");
  return s;
}

/** What the public page shows. */
export function publicChat(crm: SpectreCRM, key: string) {
  const s = byKey(crm, key);
  return { title: s.title, greeting: s.greeting };
}

/** A visitor's message. Returns the contact and whether they were new, for automations. */
export async function receiveChat(crm: SpectreCRM, key: string, raw: Record<string, unknown>) {
  const s = byKey(crm, key);
  const ws = s.workspace;
  const name = String(raw.name ?? "").trim().slice(0, 120);
  const email = String(raw.email ?? "").trim().toLowerCase().slice(0, 200) || undefined;
  const phone = String(raw.phone ?? "").trim().slice(0, 40) || undefined;
  const text = String(raw.message ?? "").trim().slice(0, CHAT_LIMITS.message);
  if (!name) throw new SpectreError("invalid", "Please tell us your name");
  if (!email && !phone) throw new SpectreError("invalid", "Please leave an email address or phone number so we can reply");
  if (email && !EMAIL.test(email)) throw new SpectreError("invalid", "That email address doesn't look right");
  if (phone && phone.replace(/\D/g, "").length < 7) throw new SpectreError("invalid", "That phone number doesn't look right");
  if (!text) throw new SpectreError("invalid", "Write a message");

  const actor = "webchat";
  let contact: Contact | undefined = findContact(crm, ws, email, phone);
  if (contact?.optedOut) throw new SpectreError("opted_out", "Thanks. This address has asked not to be contacted, so we didn't save the message.");
  const created = !contact;
  const before = new Set(contact?.tags ?? []);
  if (!contact) {
    contact = await crm.addContact(ws, actor, { name, email, phone, tags: s.tags, source: "webchat" });
  } else {
    contact = await crm.updateContact(ws, actor, contact.id, { email: contact.email ?? email, phone: contact.phone ?? phone, tags: normalizeTags([...(contact.tags ?? []), ...s.tags]) });
  }
  const m: Message = {
    id: `ms_${randomUUID()}`, workspace: ws, contactId: contact.id, channel: "chat", direction: "in",
    body: text, status: "received", at: crm.now().toISOString(), by: `contact:${contact.id}`, read: false,
  };
  crm.store.messages.set(m.id, m);
  await crm.record(actor, `message:${m.id}`, { event: "received", channel: "chat", contact: contact.id });
  return { contact, created, addedTags: (contact.tags ?? []).filter((t) => !before.has(t)), replyBy: contact.email ? "email" : "text" };
}
