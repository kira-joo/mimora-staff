/**
 * Resolves once every image under `root` has finished loading or erroring, or after `timeoutMs` — whichever comes first.
 * A printed sheet must not be captured while a thumbnail is still in flight; the cap means one slow or dead image
 * delays printing by a few seconds at most and never blocks it.
 */
export function waitForImages(root: ParentNode, timeoutMs = 3000): Promise<void> {
  const pending = Array.from(root.querySelectorAll("img")).filter((image) => !image.complete);
  if (pending.length === 0) return Promise.resolve();

  return new Promise<void>((resolve) => {
    let remaining = pending.length;
    const timer = setTimeout(resolve, timeoutMs);
    const settle = () => {
      remaining -= 1;
      if (remaining === 0) {
        clearTimeout(timer);
        resolve();
      }
    };
    for (const image of pending) {
      image.addEventListener("load", settle, { once: true });
      image.addEventListener("error", settle, { once: true });
    }
  });
}
