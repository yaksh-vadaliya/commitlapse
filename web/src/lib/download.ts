/** Downloads that notice when a connection goes silent, instead of waiting for ever. */

export class Stalled extends Error {}

/** Passes a stream on, and fails it when nothing arrives for `silence` milliseconds. */
export function watch(source: ReadableStream<Uint8Array>, silence: number): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Stalled('The download stopped.')), silence);
      });
      try {
        const { done, value } = await Promise.race([reader.read(), late]);
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        reader.cancel().catch(() => {});
      } finally {
        clearTimeout(timer);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

export async function download(address: string, silence = 8000): Promise<ReadableStream<Uint8Array>> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Stalled('The server did not answer.')), silence);
  try {
    const answer = await fetch(address, { signal: stop.signal });
    if (!answer.ok || !answer.body) throw new Error(answer.statusText);
    return watch(answer.body, silence);
  } finally {
    clearTimeout(timer);
  }
}
