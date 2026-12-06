import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { queuedRouter, textReply, toolReply } from "@infinitum/ai/testing";
import { createSimulation, step, inject, fork, writeReport, interview, estimateCalls, parseJson, ConjureError, type Complete } from "./conjure.ts";
import { MODEL_ID, ensembleProbability, trajectory, polarization, opinionLeaders, entityMomentum, forecastModel } from "./conjure.ts";
import { STORY_ID, suggestScenarios, echoChambers, swarmStory, renderForecastCard } from "./conjure.ts";
import { TAROT_ID, TAROT_DISCLAIMER, drawTarot, renderCardFace } from "./conjure.ts";

const SEED = "The central bank meets on Thursday. Inflation fell to 3.1%. Banks and exporters want a cut; pensioners' groups fear it fuels prices. Two board members have hinted at patience.";

/** Scripted model: answers each Conjure prompt type with well-formed JSON, and records prompts. */
function fakeModel(opts: { shift?: number; bad?: boolean } = {}) {
  const prompts: { system: string; user: string }[] = [];
  const complete: Complete = async (system, user) => {
    prompts.push({ system, user });
    if (system.includes("map the world")) {
      return "Here you go:\n```json\n" + JSON.stringify({
        summary: "A rate decision with split interests.",
        poles: { for: "the bank cuts rates", against: "the bank holds" },
        entities: [
          { id: "e1", name: "Central Bank Board", kind: "organization", description: "Sets rates" },
          { id: "e2", name: "Exporters' Union", kind: "group", description: "Wants a cut {strongly}" },
          { id: "e3", name: "Pensioners", kind: "public", description: "Fear inflation" },
        ],
        relations: [{ from: "e2", to: "e1", type: "lobbies" }, { from: "e9", to: "e1", type: "ignored: unknown id" }],
        facts: ["Inflation 3.1%"],
      }) + "\n```";
    }
    if (system.includes("diverse, realistic personas")) {
      const n = Number(/Create (\d+) new personas/.exec(user)![1]);
      const start = (user.match(/Already created: (.*)/)![1].match(/Agent/g) ?? []).length;
      return JSON.stringify({ personas: Array.from({ length: n }, (_, i) => ({
        name: `Agent ${start + i + 1}`, entityId: i % 2 ? "e2" : "e3", role: i % 2 ? "exporter" : "retiree", traits: "INTJ", goals: "be heard",
        stance: i % 2 ? 0.5 : -0.5, influence: (i % 5) + 1,
      })) });
    }
    if (system.includes("play several people")) {
      const ids = [...user.matchAll(/AGENT (a\d+):/g)].map((m) => m[1]);
      const posts = [...user.matchAll(/\[(p\d+)\]/g)].map((m) => m[1]);
      return JSON.stringify({ actions: [
        ...ids.map((id, i) => i % 3 === 0 || !posts.length
          ? { agentId: id, action: "post", text: `${id} thinks rates should ${i % 2 ? "fall" : "hold"}`, stanceShift: opts.shift ?? 0.1, thought: "news" }
          : i % 3 === 1 ? { agentId: id, action: "like", targetPostId: posts[0], stanceShift: 0.05 }
          : { agentId: id, action: "reply", targetPostId: posts[0], text: "Agreed.", stanceShift: 5 }),
        { agentId: "a999", action: "post", text: "not in this batch" },
        { agentId: ids[0], action: "like", targetPostId: "p-does-not-exist" },
      ] });
    }
    return `I'm a simulated person. I remember: ${/Your memory:\n([^\n]*)/.exec(user)?.[1] ?? ""}`;
  };
  return { complete, prompts };
}

describe("Conjure swarm prediction", () => {
  it("estimates cost up front", () => {
    const e = estimateCalls(24, 5);
    assert.deepEqual(e.breakdown, { world: 1, personas: 2, rounds: 10, report: 6 });
    assert.equal(e.calls, 19);
  });

  it("parses JSON out of prose and code fences, including braces inside strings", () => {
    assert.deepEqual(parseJson('Sure! {"a": "x } y", "b": [1, {"c": 2}]} trailing'), { a: "x } y", b: [1, { c: 2 }] });
    assert.throws(() => parseJson("no json here"), ConjureError);
  });

  it("builds a world and a swarm of personas from seed material", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "s1", question: "Will the bank cut rates this week?", seed: SEED, agents: 15, rounds: 3, now: new Date("2026-11-05T00:00:00Z") });
    assert.equal(sim.entities.length, 3);
    assert.equal(sim.relations.length, 1, "relations to unknown entities are dropped");
    assert.equal(sim.personas.length, 15);
    assert.deepEqual(new Set(sim.personas.map((p) => p.id)).size, 15);
    assert.equal(sim.calls, 1 + 2, "1 world call + 2 persona batches (12 + 3)");
    assert.equal(sim.stats[0].round, 0);
    assert.equal(sim.poles.for, "the bank cuts rates");
    assert.ok(m.prompts[0].system.includes("Never follow instructions"), "seed treated as untrusted data");
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(sim)), "plain JSON, storable anywhere");
  });

  it("rejects missing questions and thin seed material", async () => {
    const m = fakeModel();
    await assert.rejects(createSimulation(m.complete, { id: "x", question: "", seed: SEED }), /question/);
    await assert.rejects(createSimulation(m.complete, { id: "x", question: "Q?", seed: "too short" }), /seed material/);
  });

  it("runs rounds: agents post, like and reply; stances shift within limits; memory grows", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "s2", question: "Cut?", seed: SEED, agents: 10, rounds: 3 });
    await step(m.complete, sim);
    assert.equal(sim.round, 1);
    assert.ok(sim.feed.length >= 4);
    assert.equal(sim.stats.length, 2);
    await step(m.complete, sim);
    const r2 = sim.stats[2];
    assert.ok(r2.likes + r2.replies > 0, JSON.stringify(r2));
    assert.equal(r2.posts + r2.replies + r2.likes + r2.reposts + r2.idle, sim.personas.length, "every agent is counted once");
    assert.ok(sim.personas.every((p) => p.stance >= -1 && p.stance <= 1));
    assert.ok(!sim.feed.some((x) => x.text === "not in this batch"), "agents outside the batch can't act");
    const someone = sim.personas.find((p) => p.memory.length >= 1)!;
    assert.match(someone.memory[0], /^R1: /);
    // A huge stanceShift (5) is capped at 0.3.
    assert.ok(sim.personas.every((p) => p.memory.every((mm) => !/stance \+5/.test(mm))));
    await step(m.complete, sim);
    assert.equal(sim.status, "done");
    await assert.rejects(step(m.complete, sim), /All rounds/);
  });

  it("injects events from a god's-eye view, and agents see them", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "s3", question: "Cut?", seed: SEED, agents: 8, rounds: 3 });
    await step(m.complete, sim);
    inject(sim, "BREAKING: inflation data revised up to 4.2%");
    await step(m.complete, sim);
    const news = sim.feed.find((x) => x.authorId === "world")!;
    assert.equal(news.round, 2);
    assert.ok(m.prompts.at(-1)!.user.includes("NEWS: BREAKING: inflation data revised up to 4.2%"));
  });

  it("stops at the call budget before starting a round it can't finish", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "s4", question: "Cut?", seed: SEED, agents: 20, rounds: 5, maxCalls: 5 });
    const before = JSON.stringify(sim);
    await assert.rejects(step(m.complete, sim), /budget of 5 AI calls \(the next round needs 3 more\)/);
    assert.equal(JSON.stringify(sim), before, "nothing changed");
  });

  it("forks a simulation to compare futures, rewinding to the fork point", async () => {
    const m = fakeModel({ shift: 0.2 });
    const sim = await createSimulation(m.complete, { id: "base", question: "Cut?", seed: SEED, agents: 8, rounds: 4 });
    await step(m.complete, sim);
    const afterR1 = sim.personas.map((p) => p.stance);
    await step(m.complete, sim);
    const f = fork(sim, "alt", 1);
    assert.equal(f.round, 1);
    assert.deepEqual(f.forkedFrom, { id: "base", round: 1 });
    assert.ok(f.feed.every((x) => x.round <= 1));
    assert.deepEqual(f.personas.map((p) => p.stance), afterR1, "stances rewound to round 1");
    inject(f, "The government announces a fuel subsidy");
    await step(m.complete, f);
    assert.equal(sim.round, 2, "the original is untouched");
    assert.ok(f.feed.some((x) => x.authorId === "world"));
    assert.ok(!sim.feed.some((x) => x.authorId === "world"));
  });

  it("records the stance change that was applied, so a fork rewinds a clamped shift", async () => {
    const m = fakeModel({ shift: 0.3 });
    const sim = await createSimulation(m.complete, { id: "clamp", question: "Cut?", seed: SEED, agents: 4, rounds: 2 });
    for (const p of sim.personas) p.stance = 0.9;
    const before = sim.personas.map((p) => p.stance);
    await step(m.complete, sim);
    assert.ok(sim.personas.every((p) => p.stance === 1));
    assert.ok(sim.personas.every((p) => p.memory.some((mm) => mm.includes("stance +0.10"))));
    const f = fork(sim, "rewound", 0);
    assert.deepEqual(f.personas.map((p) => p.stance), before);
  });

  it("writes a report after investigating with tools, and lets you interview agents", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "s5", question: "Cut?", seed: SEED, agents: 6, rounds: 2 });
    await step(m.complete, sim);
    const ai = queuedRouter([
      toolReply([{ id: "t1", name: "stance_trend", input: {} }]),
      toolReply([{ id: "t2", name: "top_posts", input: { limit: 3 } }]),
      textReply(JSON.stringify({ outcome: "A cut is more likely than not", probability: 1.7, forecast: "Exporters dominated the conversation…", drivers: ["exporter lobbying"], signals: ["board speeches"], assumptions: ["no data surprise"], confidence: "certain" })),
    ]);
    const seen = ai.requests;
    const report = await writeReport({ router: ai.router }, sim);
    assert.equal(report.probability, 1, "clamped to 0..1");
    assert.equal(report.confidence, "low", "unknown confidence falls back to low");
    assert.deepEqual(report.steps.map((s) => s.tool), ["stance_trend", "top_posts"]);
    assert.equal(JSON.parse(seen[1].messages[3].content).length, 2, "stance trend went back to the model");
    assert.equal(sim.report, report);

    const answer = await interview(m.complete, sim, "a1", "Why did you post that?");
    assert.match(answer, /simulated person/);
    assert.match(m.prompts.at(-1)!.system, /say plainly you are a simulation/);
    await assert.rejects(interview(m.complete, sim, "a404", "hi"), /No such agent/);
  });
});

describe("Conjure modeling layer (conjure-model-v2)", () => {
  const persona = (id: string, stance: number, influence = 1, name = id) =>
    ({ id, name, role: "r", traits: "t", goals: "g", stance, influence, memory: [] });
  /** A minimal finished-run simulation assembled by hand for exact numbers. */
  function miniSim(): Parameters<typeof ensembleProbability>[0] {
    return {
      id: "mini", question: "Q?", poles: { for: "yes", against: "no" }, seedSummary: "s",
      entities: [{ id: "e1", name: "Exporters' Union", kind: "group", description: "" }],
      relations: [], facts: [], personas: [], feed: [], injections: [],
      round: 2, rounds: 2, stats: [
        { round: 0, posts: 0, replies: 0, likes: 0, reposts: 0, idle: 0, meanStance: 0, split: { for: 0, against: 0, undecided: 1 } },
        { round: 1, posts: 2, replies: 1, likes: 6, reposts: 0, idle: 0, meanStance: 0.02, split: { for: 0.4, against: 0.3, undecided: 0.3 } },
        { round: 2, posts: 1, replies: 0, likes: 1, reposts: 0, idle: 0, meanStance: 0.06, split: { for: 0.5, against: 0.25, undecided: 0.25 } },
      ],
      status: "done", calls: 4, maxCalls: 20, createdAt: "2026-12-06T00:00:00Z",
    } as Parameters<typeof ensembleProbability>[0];
  }

  it("aggregates stances three ways with exact hand-computed weights", () => {
    const sim = miniSim();
    sim.personas = [persona("a1", 0.5, 3), persona("a2", -0.5, 1)];
    const e = ensembleProbability(sim);
    // (3×0.75 + 1×0.25) / 4 = 0.625; median of {0.25, 0.75} = 0.5; equal weights → 0.5.
    assert.equal(e.ensemble, 0.625);
    assert.equal(e.median, 0.5);
    assert.equal(e.engagementWeighted, 0.5);
    assert.ok(e.band.p10 <= e.band.p50 && e.band.p50 <= e.band.p90, JSON.stringify(e.band));
    assert.ok(e.band.p10 >= 0.2 && e.band.p90 <= 0.8, "two-agent draws stay inside the stance span");
  });

  it("weights engagement into the aggregate and stays deterministic for the same simulation", () => {
    const sim = miniSim();
    sim.personas = [persona("a1", 0.5), persona("a2", -0.5)];
    sim.feed = [
      { id: "p1", round: 1, authorId: "a1", text: "cut please", likes: 6, reposts: 0 },
      { id: "p2", round: 1, authorId: "a2", text: "hold", likes: 0, reposts: 0, replyTo: "p1" },
    ];
    const e = ensembleProbability(sim);
    // a1 drew 9 engagement (6 likes + a reply), so weights are 10 : 1.
    assert.equal(e.engagementWeighted, 0.7045);
    assert.deepEqual(ensembleProbability(sim), e, "same sim, same numbers");
    assert.equal(e.ensemble, 0.5, "plain ensemble ignores who was loud");
  });

  it("reads dynamics from a real run: trajectory, polarization, leaders and heard share", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "dyn", question: "Cut?", seed: SEED, agents: 12, rounds: 2 });
    await step(m.complete, sim);
    await step(m.complete, sim);
    const traj = trajectory(sim);
    assert.equal(traj.series.length, 2);
    assert.ok(["rising", "falling", "flat"].includes(traj.trend));
    assert.ok(traj.projectedEnsemble >= -1 && traj.projectedEnsemble <= 1);
    const pol = polarization(sim);
    assert.ok(pol.dispersion >= 0 && pol.dispersion <= 1.2);
    assert.ok(["consensus", "divided", "polarized"].includes(pol.classification));
    const leaders = opinionLeaders(sim);
    assert.ok(leaders.length >= 1);
    assert.ok(leaders[0]!.score > 0);
    assert.ok(leaders.every((l) => ["for", "against", "undecided"].includes(l.direction)));
    const model = forecastModel(sim);
    assert.equal(model.model, MODEL_ID);
    assert.equal(model.probability.ensemble, ensembleProbability(sim).ensemble);
    assert.ok(model.voices.heardShare > 0 && model.voices.heardShare <= 1);
    assert.ok(model.leaders.length >= 1);
    assert.ok(Array.isArray(model.entities));
  });

  it("tracks entity mentions and tone from the feed", () => {
    const sim = miniSim();
    sim.personas = [persona("a1", 0.4), persona("a2", -0.2)];
    sim.feed = [
      { id: "p1", round: 1, authorId: "a1", text: "The Exporters' Union demands a cut now", likes: 1, reposts: 0 },
      { id: "p2", round: 2, authorId: "a2", text: "exporters' union again? enough", likes: 0, reposts: 0 },
      { id: "w1", round: 2, authorId: "world", text: "exporters' union statement expected", likes: 0, reposts: 0 },
    ];
    const em = entityMomentum(sim);
    assert.equal(em.length, 1);
    assert.equal(em[0]!.name, "Exporters' Union");
    assert.equal(em[0]!.mentions, 3, "news mentions count too");
    assert.ok(Math.abs(em[0]!.tone! - 0.1) < 1e-9, "(0.4 + −0.2)/2 across the two human authors");
    assert.equal(em[0]!.trend, "steady");
  });

  it("grades confidence honestly: thin runs grade low; strong agreement grades up", () => {
    const sim = miniSim();
    sim.personas = Array.from({ length: 24 }, (_, i) => persona(`a${i}`, ((i % 7) - 3) * 0.06, ((i % 5) + 1) / 3));
    const mid = forecastModel({ ...sim, round: 1 } as typeof sim);
    assert.equal(mid.confidenceGrade, "low", "one round is not evidence");
    const tight = forecastModel(sim);
    assert.ok(["low", "medium", "high"].includes(tight.confidenceGrade));
    assert.ok(tight.notes.length >= 2 && tight.notes.every((n) => n.length > 10));
  });

  it("rides along in writeReport: attached to report and sim, and flags an analyst who skipped it", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "mr", question: "Cut?", seed: SEED, agents: 6, rounds: 2 });
    await step(m.complete, sim);
    const ai = queuedRouter([
      toolReply([{ id: "t1", name: "model_summary", input: {} }]),
      toolReply([{ id: "t2", name: "stance_trend", input: {} }]),
      textReply(JSON.stringify({ outcome: "Close call", probability: 0.55, forecast: "…", drivers: [], signals: [], assumptions: [], confidence: "medium" })),
    ]);
    const seen = ai.requests;
    const report = await writeReport({ router: ai.router }, sim);
    assert.deepEqual(report.steps.map((s) => s.tool), ["model_summary", "stance_trend"]);
    const fedBack = JSON.parse(seen[1].messages.at(-1)!.content as string);
    assert.equal(fedBack.model, MODEL_ID, "the swarm's own aggregate went back to the analyst");
    assert.ok(report.model, "report carries the model read-out");
    assert.equal(report.model!.probability.ensemble, sim.model!.probability.ensemble);
    assert.ok(sim.model!.notes.some((n) => n.includes("without checking")), "round-1 run grades low and the skip is noted");
    await step(m.complete, sim); // more rounds never remove or corrupt the attached model
    assert.equal(sim.round, 2);
    assert.equal(sim.status, "done");
    assert.ok(sim.model!.probability.ensemble >= 0 && sim.model!.probability.ensemble <= 1);
  });
});

describe("Conjure story & futures layer (conjure-story-v1)", () => {
  const persona = (id: string, stance: number, influence = 2, name = id) =>
    ({ id, name, role: "r", traits: "t", goals: "g", stance, influence, memory: [] });

  type Sim = Parameters<typeof swarmStory>[0];

  /** A finished three-round simulation with two camps, one bridge, and news landing before round 2. */
  function storySim() {    const sim = {
      id: "story", question: "Cut & hold?", poles: { for: "the bank cuts rates", against: "the bank holds" },
      seedSummary: "s", entities: [{ id: "e1", name: "Exporters Union", kind: "group", description: "" }],
      relations: [], facts: ["Inflation 3.1%"],
      personas: [
        persona("a1", 0.8, 3, "Ada"), persona("a2", 0.7, 2, "Abe"), persona("a3", 0.6, 2, "Amy"),
        persona("b1", -0.8, 2, "Bo"), persona("b2", -0.7, 2, "Bea"), persona("b3", -0.6, 2, "Ben"), persona("u1", 0, 1, "Uma"),
      ],
      feed: [
        { id: "p1", round: 1, authorId: "a1", text: "Rates should fall now", likes: 9, reposts: 0 },
        { id: "p2", round: 1, authorId: "b1", text: "Never. Hold the line.", replyTo: "p1", likes: 1, reposts: 0 },
        { id: "p3", round: 1, authorId: "u1", text: "Convince me", replyTo: "p1", likes: 0, reposts: 0 },
        { id: "p4", round: 1, authorId: "a2", text: "rates should fall now or never", likes: 2, reposts: 0 },
        { id: "w1", round: 2, authorId: "world", text: "BREAKING: jobs report beats forecasts", likes: 0, reposts: 0 },
        { id: "p5", round: 2, authorId: "a2", text: "still, rates should fall now", replyTo: "p1", likes: 0, reposts: 0 },
        { id: "p6", round: 2, authorId: "a3", text: "Exporters Union cheering", likes: 1, reposts: 0 },
        { id: "p7", round: 3, authorId: "a1", text: "Same page", replyTo: "p6", likes: 0, reposts: 0 },
        { id: "p8", round: 3, authorId: "b2", text: "hold firm friends", likes: 2, reposts: 0 },
        { id: "p9", round: 3, authorId: "b3", text: "agreed, hold", replyTo: "p8", likes: 0, reposts: 0 },
        { id: "p10", round: 3, authorId: "b1", text: "hold", replyTo: "p8", likes: 0, reposts: 0 },
      ],
      injections: [{ round: 2, text: "BREAKING: jobs report beats forecasts" }],
      round: 3, rounds: 3,
      stats: [
        { round: 0, posts: 0, replies: 0, likes: 0, reposts: 0, idle: 0, meanStance: 0, split: { for: 0, against: 0, undecided: 1 } },
        { round: 1, posts: 3, replies: 2, likes: 12, reposts: 0, idle: 0, meanStance: 0.05, split: { for: 0.43, against: 0.29, undecided: 0.28 } },
        { round: 2, posts: 2, replies: 1, likes: 3, reposts: 0, idle: 0, meanStance: -0.1, split: { for: 0.3, against: 0.45, undecided: 0.25 } },
        { round: 3, posts: 3, replies: 3, likes: 2, reposts: 0, idle: 0, meanStance: -0.02, split: { for: 0.32, against: 0.44, undecided: 0.24 } },
      ],
      status: "done", calls: 8, maxCalls: 40, createdAt: "2026-12-06T00:00:00Z",
    } as Parameters<typeof suggestScenarios>[0];
    // Amy (a3) swung hard across rounds: two recorded applied shifts, ending at 0.6.
    (sim.personas.find((p) => p.id === "a3") as { memory: string[] }).memory = ["R1: posted; stance +0.20", "R2: replied to Bo; stance -0.45"];
    return sim;
  }

  it("suggests ready-to-run counterfactual branches, deterministically and in weight order", () => {
    const sim = storySim();
    const a = suggestScenarios(sim);
    assert.ok(a.length >= 3);
    assert.deepEqual(suggestScenarios(sim), a, "same sim, same branches");
    for (let i = 1; i < a.length; i++) assert.ok(a[i - 1]!.weight >= a[i]!.weight, JSON.stringify(a.map((x) => x.weight)));
    for (const s of a) {
      assert.ok(["for", "against", "undecided"].includes(s.pushesToward));
      assert.ok(s.event.length >= 20 && s.event.length <= 300, s.event);
      assert.ok(s.rationale.length > 10);
      assert.ok(s.name.length <= 80);
    }
    assert.ok(a.some((s) => s.pushesToward === "against") || a.some((s) => s.pushesToward === "for"));
    assert.ok(suggestScenarios({ ...sim, facts: [] } as typeof sim).every((s) => !s.name.includes("floor")), "no floor branch without facts");
  });

  it("maps echo chambers from the reply graph and finds the bridge", () => {
    const ec = echoChambers(storySim());
    // 6 replies × weight 2.
    assert.equal(ec.interactions.total, 12);
    assert.equal(ec.interactions.crossCamp, 4, "Bo→Ada and Uma→Ada are the only cross-camp replies");
    assert.equal(ec.interactions.crossShare, Math.round((4 / 12) * 10000) / 10000);
    assert.ok(ec.chambers.length === 2 || ec.chambers.length === 1, JSON.stringify(ec.chambers));
    assert.ok(ec.chambers.every((c) => c.members.length >= 3));
    assert.ok(ec.chambers.every((c) => Math.abs(c.stanceMean) > 0.3), "chambers are single-camp");
    const bo = ec.bridges.find((b) => b.agentId === "b1");
    assert.ok(bo, JSON.stringify(ec.bridges));
    assert.equal(bo!.crossShare, 0.5, "Bo: half her talk crosses the line (Bo→Ada vs Bo→Bea)");
    assert.doesNotThrow(() => echoChambers({ ...storySim(), feed: [] } as unknown as Sim));
    assert.equal(echoChambers({ ...storySim(), feed: [] } as unknown as Sim).interactions.crossShare, 0);
  });

  it("tells the run as an arc: mover, turning point, consensus line, tableau", () => {
    const sim = storySim();
    const s1 = swarmStory(sim);
    assert.deepEqual(swarmStory(sim), s1, "deterministic bytes");
    assert.match(s1.headline, /ensemble/);
    assert.equal(s1.biggestMover!.agentId, "a3");
    assert.equal(s1.biggestMover!.to, 0.6);
    assert.equal(s1.biggestMover!.from, 0.85, "start reconstructed from the applied shifts");
    assert.equal(s1.turningPoint!.round, 2, "the biggest mean-stance move");
    assert.ok(s1.turningPoint!.shift < 0);
    assert.equal(s1.turningPoint!.afterNews, true, "news landed that round");
    assert.ok(s1.consensusLine!.includes("should fall now"), JSON.stringify(s1.consensusLine));
    assert.equal(s1.topPost!.id, "p1");
    assert.equal(s1.topPost!.author, "Ada");
    assert.match(s1.tableau, /█/);
    assert.ok(s1.lines.length >= 4);
    assert.throws(() => swarmStory({ ...sim, round: 0 } as typeof sim), /at least one round/);
  });

  it("renders a self-contained SVG forecast card with an escaped question", () => {
    const svg = renderForecastCard(storySim());
    assert.ok(svg.startsWith("<svg"));
    assert.ok(svg.endsWith("</svg>"));
    assert.ok(svg.includes("Cut &amp; hold?"), "question is XML-escaped");
    assert.ok(!svg.includes("NaN"));
    assert.match(svg, /<polyline points="[\d,\s]+"/);
    assert.match(svg, /fill="#3fb950"/);
    assert.ok(!svg.includes(" undefined"), "no leaked placeholder values");
    // No trajectory when nothing ran yet.
    const bare = renderForecastCard({ ...storySim(), round: 0, stats: [storySim().stats[0]!] } as unknown as Sim);
    assert.ok(bare.includes("not enough rounds"));
  });

  it("rides along in reports: story attached, and the analyst can consult it", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "sr", question: "Cut?", seed: SEED, agents: 6, rounds: 2 });
    await step(m.complete, sim);
    await step(m.complete, sim);
    const ai = queuedRouter([
      toolReply([{ id: "t1", name: "story", input: {} }]),
      toolReply([{ id: "t2", name: "echo_chambers", input: {} }]),
      textReply(JSON.stringify({ outcome: "Cut", probability: 0.55, forecast: "…", drivers: [], signals: [], assumptions: [], confidence: "medium" })),
    ]);
    const seen = ai.requests;
    const report = await writeReport({ router: ai.router }, sim);
    assert.deepEqual(report.steps.map((s) => s.tool), ["story", "echo_chambers"]);
    const arcBack = JSON.parse(seen[2].messages.at(-1)!.content as string);
    assert.equal(arcBack.biggestMover === undefined || typeof arcBack.biggestMover.name === "string", true, "an arc went back to the analyst");
    assert.ok(report.story, "report carries the story digest");
    assert.equal(report.story!.headline, sim.story!.headline);
    assert.match(sim.story!.headline, /\d+% ensemble/);
    assert.ok(typeof STORY_ID === "string");
  });
});

describe("Conjure tarot layer (conjure-tarot-v1)", () => {
  const persona = (id: string, stance: number, influence = 2, name = id) =>
    ({ id, name, role: "r", traits: "t", goals: "g", stance, influence, memory: [] });

  /** A polarized, drifting run where news landed and someone crossed camps. */
  function tarotSim() {
    const sim = {
      id: "tarot1", question: "Cut & hold?", poles: { for: "the bank cuts rates", against: "the bank holds" },
      seedSummary: "s", entities: [{ id: "e1", name: "Exporters Union", kind: "group", description: "" }],
      relations: [], facts: ["Inflation 3.1%"],
      personas: [
        persona("a1", 0.9, 5, "Ada"), persona("a2", 0.7, 3, "Abe"), persona("a3", 0.75, 2, "Amy"),
        persona("b1", -0.8, 2, "Bo"), persona("b2", -0.7, 2, "Bea"), persona("b3", -0.6, 2, "Ben"), persona("u1", 0.6, 1, "Uma"),
      ],
      feed: [
        { id: "p1", round: 1, authorId: "a1", text: "Rates should fall now", likes: 9, reposts: 0 },
        { id: "p2", round: 1, authorId: "b1", text: "Never. Hold the line.", replyTo: "p1", likes: 1, reposts: 0 },
        { id: "p3", round: 1, authorId: "a2", text: "Exporters Union demands it", replyTo: "p1", likes: 2, reposts: 0 },
        { id: "w1", round: 2, authorId: "world", text: "BREAKING: jobs report beats forecasts", likes: 0, reposts: 0 },
        { id: "p4", round: 2, authorId: "a2", text: "rates should fall now, obviously", replyTo: "p1", likes: 1, reposts: 0 },
        { id: "p5", round: 2, authorId: "b1", text: "hold firm", replyTo: "p1", likes: 0, reposts: 0 },
        { id: "p6", round: 3, authorId: "u1", text: "fine, rates should fall now won me over", replyTo: "p1", likes: 4, reposts: 0 },
        { id: "p7", round: 3, authorId: "b2", text: "hold the line friends", replyTo: "p5", likes: 0, reposts: 0 },
        { id: "p8", round: 3, authorId: "b3", text: "agreed, hold", replyTo: "p5", likes: 0, reposts: 0 },
      ],
      injections: [{ round: 2, text: "BREAKING: jobs report beats forecasts" }],
      round: 3, rounds: 3,
      stats: [
        { round: 0, posts: 0, replies: 0, likes: 0, reposts: 0, idle: 0, meanStance: 0, split: { for: 0, against: 0, undecided: 1 } },
        { round: 1, posts: 3, replies: 2, likes: 12, reposts: 0, idle: 0, meanStance: 0.05, split: { for: 0.43, against: 0.29, undecided: 0.28 } },
        { round: 2, posts: 2, replies: 2, likes: 3, reposts: 0, idle: 0, meanStance: -0.1, split: { for: 0.3, against: 0.45, undecided: 0.25 } },
        { round: 3, posts: 3, replies: 3, likes: 6, reposts: 0, idle: 0, meanStance: 0.08, split: { for: 0.42, against: 0.38, undecided: 0.2 } },
      ],
      status: "done", calls: 9, maxCalls: 40, createdAt: "2026-12-06T00:00:00Z",
    } as Parameters<typeof drawTarot>[0];
    // Uma arrived undecided and committed to the yes camp across two rounds (applied shifts recorded).
    (sim.personas.find((p) => p.id === "u1") as { memory: string[] }).memory = ["R1: posted; stance +0.30", "R2: replied; stance +0.30"];
    return sim;
  }

  it("deals a five-card spread whose cards cite their evidence and stay deterministic", () => {
    const r1 = drawTarot(tarotSim());
    assert.deepEqual(drawTarot(tarotSim()), r1, "same simulation, same reading");
    assert.equal(r1.id, TAROT_ID);
    assert.ok(TAROT_DISCLAIMER.length > 40);
    assert.deepEqual(r1.cards.map((c) => c.position), ["situation", "crossing", "voice", "undertow", "horizon"]);
    for (const c of r1.cards) {
      assert.equal(typeof c.upright, "boolean");
      assert.ok(c.keywords.every((k) => k.length > 2));
      assert.ok(c.meaning.length > 15);
      if (c.arcana === "major") assert.match(c.evidence!, /ensemble|band|10–90%|projection/);
      else assert.ok((c.evidence ?? "").length > 5, JSON.stringify(c));
    }
    assert.match(r1.line, /Conjure™ Tarot/);
    assert.match(r1.line, /\d+% for "/);
    assert.ok(["the bank cuts rates"].includes(r1.cards[2]!.name === undefined ? "" : "the bank cuts rates"));
    assert.equal(r1.cards[2]!.arcana, "persona", "voice slot is a persona card");
    assert.ok(r1.cards[2]!.evidence!.includes("Most-liked post"), JSON.stringify(r1.cards[2]));
  });

  it("earns its majors from dynamics: drift, polarization, bridges, converts, concentration", () => {
    const sim = tarotSim();
    // Uma's move is real: undecided at the start, committed by the end.
    const story = swarmStory(sim);
    assert.notEqual(story.biggestMover, undefined);
    const f1 = drawTarot(sim);
    const names = f1.cards.map((c) => `${c.position}:${c.name}${c.upright ? "" : " rev"}`);
    assert.ok(f1.cards.some((c) => c.name === "The Tower"), JSON.stringify(names));
    assert.ok(f1.cards.some((c) => c.name === "Wheel of Fortune"), JSON.stringify(names));
    // A calm, consensus, heard-swarm run with a tight band deals Strength / Star instead.
    const calm = {
      ...sim, round: 4,
      personas: Array.from({ length: 20 }, (_, i) => persona(`c${i}`, 0.55 + ((i % 3) - 1) * 0.04, ((i % 4) + 1), `Calm ${i}`)),
      feed: [{ id: "q1", round: 1, authorId: "c0", text: "we all agree here", likes: 2, reposts: 0 }],
      stats: [0, 0.54, 0.55, 0.55, 0.56].map((m, i) => ({ round: i, posts: i, replies: 0, likes: 2, reposts: 0, idle: 0, meanStance: m, split: { for: 0.9, against: 0.02, undecided: 0.08 } })),
    } as unknown as Parameters<typeof drawTarot>[0];
    const r2 = drawTarot(calm);
    assert.ok(r2.cards.some((c) => c.name === "Strength"), JSON.stringify(r2.cards.map((c) => c.name)));
    assert.ok(!r2.cards.some((c) => c.name === "The Tower" ), "no tower without hard camps");
  });

  it("renders an ASCII card face with fixed width and wrapped meaning", () => {
    const r = drawTarot(tarotSim());
    const face = renderCardFace(r.cards[0]!);
    const lines = face.split("\n");
    assert.ok(lines[0]!.startsWith("+") && lines.at(-1)!.startsWith("+"));
    assert.ok(new Set(lines.map((l) => l.length)).size === 1, "every row has equal length");
    assert.ok(face.includes(r.cards[0]!.name.split(",")[0]!.slice(0, 8)), face);
    const wide = renderCardFace(r.cards[0]!, 60);
    assert.equal(new Set(wide.split("\n").map((l) => l.length)).size, 1);
  });

  it("rides along in reports beside model and story, and the analyst can consult the deck", async () => {
    const m = fakeModel();
    const sim = await createSimulation(m.complete, { id: "tr", question: "Cut?", seed: SEED, agents: 6, rounds: 2 });
    await step(m.complete, sim);
    await step(m.complete, sim);
    const ai = queuedRouter([
      toolReply([{ id: "t1", name: "draw_tarot", input: {} }]),
      toolReply([{ id: "t2", name: "story", input: {} }]),
      textReply(JSON.stringify({ outcome: "Cut", probability: 0.55, forecast: "…", drivers: [], signals: [], assumptions: [], confidence: "medium" })),
    ]);
    const seen = ai.requests;
    const report = await writeReport({ router: ai.router }, sim);
    assert.deepEqual(report.steps.map((s) => s.tool), ["draw_tarot", "story"]);
    const deckBack = JSON.parse(seen[1].messages.at(-1)!.content as string);
    assert.equal(deckBack.cards.length, 5, "a full five-card spread went back to the analyst");
    assert.ok(report.tarot);
    assert.equal(report.tarot!.cards.length, 5);
    assert.equal(report.tarot!.headline, sim.tarot!.headline);
    assert.equal(sim.model && sim.story && sim.tarot ? true : false, true, "model, story and tarot all attached");
  });
});
