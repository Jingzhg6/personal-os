import { describe, expect, it } from "vitest";

import { flagsForPlacement, foldSubtasks, matrixPlacement, matrixPlacements } from "./eisenhower";

describe("Eisenhower placement", () => {
  it("maps the urgent / important flags to quadrants", () => {
    expect(matrixPlacement({ isUrgent: true, isImportant: true })).toBe("do");
    expect(matrixPlacement({ isUrgent: false, isImportant: true })).toBe("schedule");
    expect(matrixPlacement({ isUrgent: true, isImportant: false })).toBe("delegate");
    expect(matrixPlacement({ isUrgent: false, isImportant: false })).toBe("eliminate");
  });

  it("keeps tasks unsorted until both flags are decided", () => {
    expect(matrixPlacement({ isUrgent: null, isImportant: null })).toBe("unsorted");
    expect(matrixPlacement({ isUrgent: true, isImportant: null })).toBe("unsorted");
    expect(matrixPlacement({ isUrgent: null, isImportant: false })).toBe("unsorted");
  });

  it("round-trips every placement through its flags", () => {
    for (const placement of matrixPlacements) {
      expect(matrixPlacement(flagsForPlacement(placement))).toBe(placement);
    }
  });
});

describe("foldSubtasks", () => {
  it("folds loaded subtasks under their parent, at any depth", () => {
    const tasks = [
      { id: "a", parentTaskId: null },
      { id: "a1", parentTaskId: "a" },
      { id: "a1x", parentTaskId: "a1" },
      { id: "b", parentTaskId: null },
    ];
    const { roots, childrenOf } = foldSubtasks(tasks);
    expect(roots.map((t) => t.id)).toEqual(["a", "b"]);
    expect(childrenOf.get("a")?.map((t) => t.id)).toEqual(["a1"]);
    expect(childrenOf.get("a1")?.map((t) => t.id)).toEqual(["a1x"]);
  });

  it("keeps a subtask as its own card when its parent is not shown", () => {
    const { roots, childrenOf } = foldSubtasks([{ id: "c1", parentTaskId: "closed-parent" }]);
    expect(roots.map((t) => t.id)).toEqual(["c1"]);
    expect(childrenOf.size).toBe(0);
  });
});
