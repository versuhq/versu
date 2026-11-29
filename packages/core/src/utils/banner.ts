import { VERSION, PACKAGE_NAME } from "./version.js";
import { logger } from "./logger.js";

const info = `${PACKAGE_NAME} v${VERSION}`;

const banner: string = `
██╗   ██╗███████╗██████╗ ███████╗██╗   ██╗   ██╗ ▄▄▄▄▄▄▄▄▄▄▄ ██╗
██║   ██║██╔════╝██╔══██╗██╔════╝██║   ██║   ██║ ▓▓▓▓▓ ▓▓▓▓▓ ██║
██║   ██║█████╗  ██████╔╝███████╗██║   ██║   ██║ ▓▓▓ ▓▓▓▓▓ ▓ ██║
╚██╗ ██╔╝██╔══╝  ██╔══██╗╚════██║██║   ██║   ██║ ▓▓▓▓▓ ▓▓▓ ▓ ██║
 ╚████╔╝ ███████╗██║  ██║███████║╚██████╔╝   ██║ ▓▓▓▓ ▓▓▓▓▓▓ ██║
  ╚═══╝  ╚══════╝╚═╝  ╚═╝╚══════╝ ╚═════╝    ╚═╝ ▀▀▀▀▀▀▀▀▀▀▀ ╚═╝

${info.padStart(64)}
`;

/** Logs the banner and tagline the CLI and the GitHub Action start with. */
export function logBanner(): void {
  logger.info(banner);
  logger.info("Composing the history of your code, one version at a time");
}
