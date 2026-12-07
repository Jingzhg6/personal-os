import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createCallerFactory } from "@/shared/trpc/init";
import { createTestDb, resetDb } from "@/test/db";
import { createSeededUser } from "@/test/factories";

import { createAppEventBus } from "./event-bus";
import { appRouter } from "./trpc/root";

/*
 * P2 calendar (ADR 0031) through the real routers: block status and the 待处理 tray, internal
 * events, deadline / milestone markers, and the saved layer choice. Every read is per user.
 */

const { db, close } = createTestDb();
const bus = createAppEventBus();
const caller = createCallerFactory(appRouter);

async function setup() {
  const user = await createSeededUser(db);
  const api = caller({ db, bus, userId: user.id, resHeaders: null });
  await api.settings.update({ timeZone: "UTC" });
  return { user, api };
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
const isoDay = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeEach(() => resetDb(db));
afterAll(() => close());

describe("block status and the pending tray", () => {
  it("lists planned blocks of open tasks that already ended, until marked", async () => {
    const { api } = await setup();
    const open = await api.tasks.create({ title: "写周报" });
    const done = await api.tasks.create({ title: "已完成的任务" });
    const past = await api.schedule.create({
      taskId: open.id,
      startAt: hoursAgo(3),
      endAt: hoursAgo(2),
    });
    // Still running, in the future, too old, or of a closed task: not pending.
    await api.schedule.create({ taskId: open.id, startAt: hoursAgo(1), endAt: hoursAgo(-1) });
    await api.schedule.create({ taskId: open.id, startAt: hoursAgo(-5), endAt: hoursAgo(-6) });
    await api.schedule.create({
      taskId: open.id,
      startAt: hoursAgo(24 * 40),
      endAt: hoursAgo(24 * 40 - 1),
    });
    await api.schedule.create({ taskId: done.id, startAt: hoursAgo(5), endAt: hoursAgo(4) });
    await api.tasks.complete({ id: done.id });

    expect((await api.schedule.pending()).map((b) => b.id)).toEqual([past.id]);

    const marked = await api.schedule.setStatus({ id: past.id, status: "done" });
    expect(marked.status).toBe("done");
    expect(await api.schedule.pending()).toEqual([]);
    // The task itself is untouched.
    expect((await api.tasks.byId({ id: open.id })).completedAt).toBeNull();

    await api.schedule.setStatus({ id: past.id, status: "planned" });
    expect(await api.schedule.pending()).toHaveLength(1);
    await api.schedule.setStatus({ id: past.id, status: "skipped" });
    expect(await api.schedule.pending()).toHaveLength(0);
  });

  it("starts as planned and is private to its owner", async () => {
    const a = await setup();
    const b = await setup();
    const task = await a.api.tasks.create({ title: "x" });
    const block = await a.api.schedule.create({
      taskId: task.id,
      startAt: hoursAgo(2),
      endAt: hoursAgo(1),
    });
    expect(block.status).toBe("planned");
    await expect(b.api.schedule.setStatus({ id: block.id, status: "done" })).rejects.toThrow();
    expect(await b.api.schedule.pending()).toEqual([]);
    expect(await a.api.schedule.pending()).toHaveLength(1);
  });
});

describe("internal events", () => {
  const range = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-12-01T00:00:00Z") };

  it("are created, moved, edited and deleted, per user", async () => {
    const a = await setup();
    const b = await setup();
    const event = await a.api.schedule.events.create({
      title: "看牙医",
      notes: "带医保卡",
      startAt: new Date("2026-11-03T09:00:00Z"),
      endAt: new Date("2026-11-03T10:00:00Z"),
    });
    expect(event).toMatchObject({ title: "看牙医", notes: "带医保卡", allDay: false });
    expect(await a.api.schedule.events.list(range)).toHaveLength(1);
    expect(await b.api.schedule.events.list(range)).toHaveLength(0);
    // Not in the range: not listed.
    expect(
      await a.api.schedule.events.list({
        from: new Date("2026-12-01T00:00:00Z"),
        to: new Date("2026-12-08T00:00:00Z"),
      }),
    ).toHaveLength(0);

    const moved = await a.api.schedule.events.update({
      id: event.id,
      title: "复诊",
      notes: null,
      startAt: new Date("2026-11-04T00:00:00Z"),
      endAt: new Date("2026-11-05T00:00:00Z"),
      allDay: true,
    });
    expect(moved).toMatchObject({ title: "复诊", notes: null, allDay: true });

    await expect(
      b.api.schedule.events.update({ ...moved, notes: null, title: "偷改" }),
    ).rejects.toThrow();
    await expect(b.api.schedule.events.delete({ id: event.id })).rejects.toThrow();
    await a.api.schedule.events.delete({ id: event.id });
    expect(await a.api.schedule.events.list(range)).toHaveLength(0);
  });

  it("reject a blank title and an end before the start", async () => {
    const { api } = await setup();
    const times = {
      startAt: new Date("2026-11-03T09:00:00Z"),
      endAt: new Date("2026-11-03T10:00:00Z"),
    };
    await expect(api.schedule.events.create({ title: "  ", ...times })).rejects.toThrow();
    await expect(
      api.schedule.events.create({ title: "x", startAt: times.endAt, endAt: times.startAt }),
    ).rejects.toThrow();
  });
});

describe("calendar markers", () => {
  it("list open tasks' deadlines and milestones in range, per user", async () => {
    const a = await setup();
    const b = await setup();
    const project = await a.api.projects.create({ name: "官网", status: "active" });
    await a.api.projects.milestones.create({
      projectId: project.id,
      name: "上线",
      dueDate: isoDay(2),
    });
    await a.api.projects.milestones.create({ projectId: project.id, name: "没有日期" });
    const due = await a.api.tasks.create({ title: "交稿", dueDate: isoDay(1), dueTime: "17:30" });
    await a.api.tasks.create({ title: "范围外", dueDate: isoDay(30) });
    const closed = await a.api.tasks.create({ title: "已完成", dueDate: isoDay(1) });
    await a.api.tasks.complete({ id: closed.id });
    const deleted = await a.api.tasks.create({ title: "已删除", dueDate: isoDay(1) });
    await a.api.tasks.delete({ id: deleted.id });

    const range = { from: isoDay(0), to: isoDay(7) };
    const markers = await a.api.schedule.markers(range);
    expect(markers.deadlines).toEqual([
      expect.objectContaining({
        taskId: due.id,
        title: "交稿",
        dueDate: isoDay(1),
        dueTime: "17:30",
      }),
    ]);
    expect(markers.milestones).toEqual([
      expect.objectContaining({
        name: "上线",
        projectName: "官网",
        dueDate: isoDay(2),
        done: false,
      }),
    ]);
    expect(await b.api.schedule.markers(range)).toEqual({ deadlines: [], milestones: [] });
  });
});

describe("calendar layers", () => {
  it("are saved per user; null means every layer", async () => {
    const { api } = await setup();
    expect((await api.settings.get()).calendarLayers).toBeNull();
    await api.settings.update({ calendarLayers: ["blocks", "events"] });
    expect((await api.settings.get()).calendarLayers).toEqual(["blocks", "events"]);
    await api.settings.update({ calendarLayers: null });
    expect((await api.settings.get()).calendarLayers).toBeNull();
  });
});
