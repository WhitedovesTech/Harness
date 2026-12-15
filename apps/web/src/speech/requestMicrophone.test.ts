import { expect, it, vi } from "vite-plus/test";
import { requestMicrophone } from "./requestMicrophone";

function setup(getUserMedia: ReturnType<typeof vi.fn>) {
  const navigator = vi.spyOn(globalThis, "navigator", "get").mockReturnValue({
    mediaDevices: { getUserMedia },
  } as unknown as Navigator);
  return {
    [Symbol.dispose]() {
      navigator.mockRestore();
    },
  };
}

it.each(["NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError"])(
  "keeps %s when no microphone was chosen",
  async (name) => {
    const error = new DOMException("Unavailable", name);
    const getUserMedia = vi.fn().mockRejectedValue(error);
    using _env = setup(getUserMedia);
    await expect(requestMicrophone("")).rejects.toBe(error);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  },
);

it("falls back to the system default when the chosen microphone is missing", async () => {
  const missing = new DOMException("Disconnected", "NotFoundError");
  const stream = {} as MediaStream;
  const getUserMedia = vi.fn().mockRejectedValueOnce(missing).mockResolvedValueOnce(stream);
  using _env = setup(getUserMedia);
  expect(await requestMicrophone("missing-mic")).toBe(stream);
  expect(getUserMedia.mock.calls).toEqual([
    [{ audio: { deviceId: { exact: "missing-mic" } } }],
    [{ audio: true }],
  ]);
});
