import { describe, expect, it, vi } from "vitest";
import { waitForImages } from "./wait-for-images";

/** A stand-in for an <img>: just what `waitForImages` touches. */
function fakeImage(complete: boolean) {
  const listeners = new Map<string, () => void>();
  return {
    complete,
    addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn),
    fire: (type: string) => listeners.get(type)?.(),
  };
}
const root = (images: Array<ReturnType<typeof fakeImage>>) => ({ querySelectorAll: () => images }) as unknown as ParentNode;

describe("waitForImages", () => {
  it("resolves at once when every image is already complete", async () => {
    await expect(waitForImages(root([fakeImage(true)]))).resolves.toBeUndefined();
  });

  it("waits for each pending image to load or fail", async () => {
    const a = fakeImage(false);
    const b = fakeImage(false);
    let done = false;
    const promise = waitForImages(root([a, b])).then(() => (done = true));
    a.fire("load");
    await Promise.resolve();
    expect(done).toBe(false);
    b.fire("error");
    await promise;
    expect(done).toBe(true);
  });

  it("gives up after the cap when an image never settles", async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      const promise = waitForImages(root([fakeImage(false)]), 3000).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(2999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await promise;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
