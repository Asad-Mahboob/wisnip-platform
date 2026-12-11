import { describe, expect, it } from "vitest";
import { classifyTurn, legacyAuthority, offeredAction } from "../app/ai/intent";

const turn = (text: string, previousAssistant?: string, previousChange = false) =>
  classifyTurn({ text, previousAssistant, previous: { change: previousChange } });

describe("turn authority from the human's own words", () => {
  it("treats discussion, research, inspection and evaluation as read-only", () => {
    for (const text of [
      "Explain how our visual runtime works.",
      "Evaluate this Flow.",
      "Let's discuss the nature of gravity.",
      "Let's explore the nature of gravity.",
      "I want to focus on why objects fall.",
      "Find a more interesting storyline.",
      "The storyline feels too conventional.",
      "Render it and inspect the result.",
      "Render it and see whether it feels cinematic.",
      "Find all the Library concepts in this Exploration.",
      "How could we improve the lighting in scene 2?",
      "Should we fix the transition?",
      "What would happen if you rewrote the narration?",
      "If we were to create the first scene, how would it open?",
      "Review the narration timing and tell me what's wrong.",
      "Which Flows are unpublished?",
      "Compare The Weight of Light with The Nature of Matter.",
      "The lighting in scene two is too dark.",
    ]) {
      const authority = turn(text);
      expect(authority.change, text).toBe(false);
      expect(authority.publish, text).toBe(false);
    }
  });

  it("treats creative development as proposals, not production changes", () => {
    for (const text of ["Create a storyboard.", "Develop the cinematic direction.", "Write three alternative storylines.",
      "Draft a screenplay outline for the Journey.", "Make a plan for the Exploration.", "Propose a few title ideas."]) {
      expect(turn(text).change, text).toBe(false);
    }
    expect(turn("Create a storyboard.").basis.join(" ")).toMatch(/creative development/);
  });

  it("authorises draft changes for explicit implementation requests", () => {
    for (const text of [
      "Good. Create the first scene.",
      "Improve the lighting and transition.",
      "Continue with the remaining scenes.",
      "Create the complete production.",
      "Create the Exploration and identify the Library concepts.",
      "Can you fix the camera in scene 3?",
      "Please shorten the opening by two seconds.",
      "Fix it.",
      "Make it more cinematic.",
      "Rewrite the narration for scene 2 so it starts with the question.",
      "Now apply the warmer palette to every scene.",
      "Let's build the opening scene.",
    ]) expect(turn(text).change, text).toBe(true);
  });

  it("recognises approval separately from execution", () => {
    const liked = turn("I like the second idea. Develop the cinematic direction.");
    expect(liked).toMatchObject({ approve: true, change: false });
    expect(turn("I approve this artistic direction.")).toMatchObject({ approve: true, change: false });
    expect(turn("Good. Create the first scene.")).toMatchObject({ approve: true, change: true });
    expect(turn("I don't like the second idea.").approve).toBe(false);
    expect(turn("The palette is not good.").approve).toBe(false);
  });

  it("answers the AI's own offer with a short yes, but not out of the blue", () => {
    const offer = "The fix is a single line in the camera setup. Shall I apply it?";
    expect(turn("Yes, go ahead", offer).change).toBe(true);
    expect(turn("ok", offer).change).toBe(true);
    expect(turn("Yes", "Gravity is the curvature of spacetime; that is the deeper picture.").change).toBe(false);
    expect(offeredAction("Would you like me to build the first scene now?")).toBe(true);
    expect(offeredAction("Which of the three directions do you prefer?")).toBe(false);
  });

  it("continues authorised work only when the previous turn was authorised", () => {
    expect(turn("Continue.", undefined, true).change).toBe(true);
    expect(turn("Keep going", undefined, false).change).toBe(false);
  });

  it("never lets publication or administration follow from creation alone", () => {
    expect(turn("Create the complete production.").publish).toBe(false);
    expect(turn("Publish it.")).toMatchObject({ publish: true, change: false });
    expect(turn("Publish the approved Flow.").publish).toBe(true);
    expect(turn("Should we publish it?").publish).toBe(false);
    expect(turn("Don't publish it yet, just fix the camera.")).toMatchObject({ publish: false });
    expect(turn("Grant Sam the editor role on this production.").administer).toBe(true);
    expect(turn("Who has the editor role?").administer).toBe(false);
  });

  it("withdraws authority on explicit negation", () => {
    expect(turn("Don't change anything yet — just tell me what you would fix.").change).toBe(false);
    expect(turn("Fix the camera, but not yet, first explain the problem.").change).toBe(false);
    expect(turn("Just discuss how you would build it.").change).toBe(false);
  });

  it("ignores imperative text inside quoted or pasted material", () => {
    expect(turn("What do you think of this narration: \"Create a world where light pushes ships across the void.\"").change).toBe(false);
    expect(turn("Is this code right?\n```js\nfix(); create(); publish();\n```").change).toBe(false);
    expect(turn("Is this code right?\n```js\npublish();\n```").publish).toBe(false);
  });

  it("recognises delegation of creative decisions", () => {
    const delegated = turn("Create the complete Flow — you decide the storyline and art direction.");
    expect(delegated).toMatchObject({ change: true, delegate: true, approve: true });
  });

  it("maps legacy modes for unfinished pre-unification jobs", () => {
    expect(legacyAuthority("ask")).toMatchObject({ change: false, publish: false, source: "legacy" });
    expect(legacyAuthority("plan").change).toBe(false);
    expect(legacyAuthority("agent")).toMatchObject({ change: true, publish: true });
    expect(legacyAuthority("create")).toMatchObject({ change: true, reviewDrafts: true });
  });
});
