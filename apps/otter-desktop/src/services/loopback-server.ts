import * as http from "node:http";
import * as Effect from "effect/Effect";

/** A server only this computer reaches, on `port`, or on a free one when it's taken. */
export const listen = (port: number, onTaken?: () => void) =>
  Effect.callback<http.Server, Error>((resume) => {
    const server = http.createServer();
    let wanted = port;
    const onError = (error: NodeJS.ErrnoException) => {
      if (!wanted || (error.code !== "EADDRINUSE" && error.code !== "EACCES")) {
        resume(Effect.fail(error));
        return;
      }
      onTaken?.();
      wanted = 0;
      server.listen(wanted, "127.0.0.1");
    };
    server.on("error", onError);
    server.once("listening", () => {
      server.off("error", onError);
      resume(Effect.succeed(server));
    });
    server.listen(wanted, "127.0.0.1");
  });

export const close = (server: http.Server) =>
  Effect.callback<void>((resume) => {
    server.close(() => resume(Effect.void));
    server.closeAllConnections();
  });
