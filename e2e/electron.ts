import { _electron as electron } from "@playwright/test";

type LaunchOptions = Parameters<typeof electron.launch>[0];

/**
 * Starts the desktop app, once more after a launch that failed for a reason of the CI machine's,
 * not the app's: a freshly provisioned Linux binary still open for writing (spawn ETXTBSY), or
 * Electron's debugging socket reset before Playwright connected under xvfb (ECONNRESET).
 * Playwright stops the process that failed, so the second launch is a fresh start.
 */
export async function launchElectron(options: LaunchOptions) {
  try {
    return await electron.launch(options);
  } catch (error) {
    if (!/spawn ETXTBSY|ECONNRESET/.test(String(error))) throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return electron.launch(options);
  }
}
