import { protectedProcedure, router } from "@/shared/trpc/init";

import {
  blockIdInput,
  createBlockInput,
  createEventInput,
  listBlocksInput,
  listMarkersInput,
  setBlockStatusInput,
  updateBlockInput,
  updateEventInput,
} from "../domain";
import {
  createBlock,
  deleteBlock,
  listBlocks,
  listPendingBlocks,
  setBlockStatus,
  updateBlock,
} from "./blocks";
import { createEvent, deleteEvent, listEvents, updateEvent } from "./events";
import { listMarkers } from "./markers";

/** Schedule Planner (V2) and internal calendar (P2). Every procedure is scoped to the signed-in user. */
export const scheduleRouter = router({
  list: protectedProcedure
    .input(listBlocksInput)
    .query(({ ctx, input }) => listBlocks(ctx.db, ctx.userId, input)),
  create: protectedProcedure
    .input(createBlockInput)
    .mutation(({ ctx, input }) => createBlock(ctx.db, ctx.userId, input)),
  update: protectedProcedure
    .input(updateBlockInput)
    .mutation(({ ctx, input }) => updateBlock(ctx.db, ctx.userId, input)),
  delete: protectedProcedure
    .input(blockIdInput)
    .mutation(({ ctx, input }) => deleteBlock(ctx.db, ctx.userId, input.id)),
  /** P2: done / skipped / planned again. */
  setStatus: protectedProcedure
    .input(setBlockStatusInput)
    .mutation(({ ctx, input }) => setBlockStatus(ctx.db, ctx.userId, input)),
  /** P2: planned blocks that already ended (the 「待处理」 tray). */
  pending: protectedProcedure.query(({ ctx }) => listPendingBlocks(ctx.db, ctx.userId)),
  /** P2: deadlines and milestones in a date range (read-only). */
  markers: protectedProcedure
    .input(listMarkersInput)
    .query(({ ctx, input }) => listMarkers(ctx.db, ctx.userId, input)),
  events: router({
    list: protectedProcedure
      .input(listBlocksInput)
      .query(({ ctx, input }) => listEvents(ctx.db, ctx.userId, input)),
    create: protectedProcedure
      .input(createEventInput)
      .mutation(({ ctx, input }) => createEvent(ctx.db, ctx.userId, input)),
    update: protectedProcedure
      .input(updateEventInput)
      .mutation(({ ctx, input }) => updateEvent(ctx.db, ctx.userId, input)),
    delete: protectedProcedure
      .input(blockIdInput)
      .mutation(({ ctx, input }) => deleteEvent(ctx.db, ctx.userId, input.id)),
  }),
});
