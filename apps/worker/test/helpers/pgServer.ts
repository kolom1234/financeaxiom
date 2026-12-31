import { createServer, type Socket } from "node:net";
import type { PGlite } from "@electric-sql/pglite";

const SSL_REQUEST = 80877103;

/**
 * Serves a PGlite database on a local port, for clients that speak the Postgres protocol (the real
 * `pg`). PGlite has a single session, so a connection waits until the one before it has ended.
 */
export async function servePglite(db: PGlite): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  let previous = Promise.resolve();
  const server = createServer((socket) => {
    sockets.add(socket);
    const turn = previous;
    previous = new Promise((resolve) => {
      socket.once("close", () => {
        sockets.delete(socket);
        resolve();
      });
    });
    socket.on("error", () => socket.destroy());
    void answer(socket, db, turn).catch((error: unknown) => socket.destroy(error as Error));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    close: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

async function answer(socket: Socket, db: PGlite, turn: Promise<void>): Promise<void> {
  let pending = Buffer.alloc(0);
  let started = false;
  for await (const chunk of socket) {
    pending = Buffer.concat([pending, chunk as Buffer]);
    // The first message has no type byte: length (4 bytes), then the body.
    for (;;) {
      const offset = started ? 1 : 0;
      if (pending.length < offset + 4) break;
      const length = offset + pending.readInt32BE(offset);
      if (pending.length < length) break;
      const message = pending.subarray(0, length);
      pending = pending.subarray(length);
      if (!started && message.readInt32BE(4) === SSL_REQUEST) {
        socket.write("N");
        continue;
      }
      if (started && message[0] === "X".charCodeAt(0)) {
        socket.end();
        return;
      }
      await turn;
      started = true;
      socket.write(await db.execProtocolRaw(message));
    }
  }
}
