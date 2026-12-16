import { commands } from "../rpc/registry.ts";
import { host } from "../host.ts";
import { messagesHere } from "../messages/here.ts";

/** Commands about the core itself. */
commands({
  core_info: () => ({
    version: process.env.PHAETHON_VERSION ?? "0.0.0-dev",
    platform: process.platform,
    desktop: host().available,
    /** Settings › Messages is shown only where Messages can be read. */
    messages: messagesHere(),
  }),
});
