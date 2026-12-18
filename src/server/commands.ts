/**
 * Loads every module that registers commands or lifecycle tasks. Each line is
 * owned by the module it imports; keep them in this order (storage first, since
 * later modules' startup tasks read the vault).
 */
import "./spaces/storage.ts";
import "./core/iu-credentials.ts";
import "./system/commands.ts";
import "./latex/commands.ts";
import "./voice/commands.ts";
import "./voice/local.ts";
import "./notebooks/commands.ts";
import "./diagnostics/commands.ts";
import "./telemetry/commands.ts";
import "./updater/commands.ts";
import "./study/commands.ts";
import "./agent/commands.ts";
import "./cli/commands.ts";
import "./lms/commands.ts";
import "./degree/commands.ts";
import "./memory/life-commands.ts";
import "./people/commands.ts";
import "./mail/commands.ts";
import "./calendar/service.ts";
import "./messages/commands.ts";
import "./mcp/commands.ts";
import "./files/explorer-import.ts";
import "./integrations/window-automation.ts";
import "./integrations/workflows.ts";
import "./integrations/desktop-flow.ts";
import "./jobs/commands.ts";
import "./background/commands.ts";
