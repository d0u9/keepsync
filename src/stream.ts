// StreamFailure is why there is no stream: an HTTP status, or null when no
// usable answer came.
export interface StreamFailure {
  status: number | null;
  retryAfterMs?: number;
  headers?: true; // the application's headers failed, and nothing was sent
  detail?: string; // why no usable answer came
}

export interface StreamHandlers {
  message(data: string): void;
  end(detail?: string): void; // the server ended the stream, or it broke: why
  fail(failure: StreamFailure): void;
}

// OpenStream sends a statement and reads the answer. The returned function
// closes the stream; no handler is called after that.
export type OpenStream = (statement: string, on: StreamHandlers) => () => void;

export type Headers = () => Record<string, string> | Promise<Record<string, string>>;

// fetchStream is the browser's OpenStream. It uses fetch, not EventSource,
// which can neither send a statement nor report a status.
export function fetchStream(url: string, headers: Headers): OpenStream {
  return (statement, on) => {
    const abort = new AbortController();
    const live = () => !abort.signal.aborted;
    const run = async () => {
      let own: Record<string, string>;
      try {
        own = await headers();
      } catch (error) {
        if (live()) on.fail({ status: null, headers: true, detail: String(error) });
        return;
      }
      const response = await fetch(url, {
        method: "POST",
        body: statement,
        cache: "no-store",
        headers: {
          ...own,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        signal: abort.signal,
      });
      const failure = failureOf(response);
      if (failure || !response.body) {
        if (live()) on.fail(failure ?? { status: null, detail: "the answer has no body" });
        abort.abort(); // the rest of the answer is of no use
      } else {
        const broken = await readEvents(response.body, (data) => live() && on.message(data)).then(
          () => undefined,
          String,
        );
        if (live()) on.end(broken);
      }
    };
    run().catch((error) => live() && on.fail({ status: null, detail: String(error) }));
    return () => abort.abort();
  };
}

function failureOf(r: Response): StreamFailure | null {
  if (r.status !== 200) {
    const retryAfterMs = parseRetryAfter(r.headers.get("Retry-After") ?? "");
    return retryAfterMs === undefined ? { status: r.status } : { status: r.status, retryAfterMs };
  }
  // A sign-in page or a proxy's page is no answer.
  const type = r.headers.get("Content-Type") ?? "";
  return type.startsWith("text/event-stream")
    ? null
    : { status: null, detail: `the answer is not an event stream but "${type}"` };
}

function parseRetryAfter(value: string): number | undefined {
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

// readEvents calls on with the data of each server-sent event.
async function readEvents(body: ReadableStream<Uint8Array>, on: (data: string) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  let data: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return; // an event without its empty line is incomplete
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.startsWith("data:")) data.push(line.slice(5));
      else if (line === "" && data.length > 0) {
        on(data.join("\n"));
        data = [];
      }
    }
  }
}
