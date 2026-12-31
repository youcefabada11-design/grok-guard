import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  authorization: string | undefined;
  body: any;
}
type Handler = (res: ServerResponse, req: IncomingMessage) => void;

/** A real HTTP server that plays xAI: each request is answered by the next handler, and the last one repeats. */
export async function fakeXai(...handlers: Handler[]) {
  const received: Received[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const handler = handlers[Math.min(received.length, handlers.length - 1)];
    received.push({ authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
    handler?.(res, req);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    received,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export const USAGE = { input_tokens: 1000, output_tokens: 200, total_tokens: 1200, cost_in_usd_ticks: 20_000_000 };

export function says(reply: unknown, extra: object = {}): Handler {
  const text = typeof reply === "string" ? reply : JSON.stringify(reply);
  return (res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        status: "completed",
        output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text }] }],
        usage: USAGE,
        ...extra,
      }),
    );
  };
}

export function fails(status: number, body = "", headers: Record<string, string> = {}): Handler {
  return (res) => {
    res.writeHead(status, headers);
    res.end(body);
  };
}
