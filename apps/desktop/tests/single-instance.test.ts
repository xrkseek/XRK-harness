import { describe, expect, it, vi } from "vitest";
import {
  claimDesktopSingleInstance,
  type DesktopSingleInstanceApplication,
} from "../src/single-instance.js";

describe("desktop single-instance ownership", () => {
  it("quits a second process without registering lifecycle work", () => {
    const quit = vi.fn();
    const on = vi.fn();
    const application = {
      requestSingleInstanceLock: () => false,
      quit,
      on,
    } satisfies DesktopSingleInstanceApplication;

    expect(claimDesktopSingleInstance(application, vi.fn())).toBe(false);
    expect(quit).toHaveBeenCalledOnce();
    expect(on).not.toHaveBeenCalled();
  });

  it("routes a later launch to the primary process", () => {
    let secondInstance: (() => void) | undefined;
    const focus = vi.fn();
    const application = {
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      on: vi.fn((_event: "second-instance", listener: () => void) => {
        secondInstance = listener;
      }),
    } satisfies DesktopSingleInstanceApplication;

    expect(claimDesktopSingleInstance(application, focus)).toBe(true);
    secondInstance?.();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("can skip focus when shouldFocus is false (quit-relaunch path)", () => {
    let secondInstance: (() => void) | undefined;
    const focus = vi.fn();
    const onSecond = vi.fn();
    const application = {
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      on: vi.fn((_event: "second-instance", listener: () => void) => {
        secondInstance = listener;
      }),
    } satisfies DesktopSingleInstanceApplication;

    expect(
      claimDesktopSingleInstance(application, focus, {
        onSecondInstance: onSecond,
        shouldFocus: () => false,
      }),
    ).toBe(true);
    secondInstance?.();
    expect(onSecond).toHaveBeenCalledOnce();
    expect(focus).not.toHaveBeenCalled();
  });

  it("runs onSecondInstance before focus so quit can be cancelled first", () => {
    let secondInstance: (() => void) | undefined;
    const order: string[] = [];
    const application = {
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      on: vi.fn((_event: "second-instance", listener: () => void) => {
        secondInstance = listener;
      }),
    } satisfies DesktopSingleInstanceApplication;

    expect(
      claimDesktopSingleInstance(
        application,
        () => {
          order.push("focus");
        },
        {
          onSecondInstance: () => {
            order.push("note");
          },
        },
      ),
    ).toBe(true);
    secondInstance?.();
    expect(order).toEqual(["note", "focus"]);
  });
});
