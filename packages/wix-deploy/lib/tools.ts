// Tools entry (DL#179): compiler-allowed, toolchain-only surfaces (validators/commands/agent-kit/
// setup). Loaded via the `./tools` export by the Jay toolchain; never by the serve path (`.`).
// The serve-time artifact store stays on `.` (compiler-free) — see index.ts.

// Setup handler
export { setupWixDeploy } from './setup.js';

// Validator
export { validate } from './validators/static-filename-validator.js';

// CLI commands
export { buildEntry } from './commands/build-entry.js';
export { uploadBackend } from './commands/upload-backend.js';
export { deployBaas } from './commands/deploy-baas.js';
export { deploy } from './commands/deploy.js';

// Building blocks of deploy-baas and deploy, for an environment without a Wix CLI login (DL #75).
// None of them calls manage.wix.com.
export {
    collectFiles,
    toBackendFiles,
    toStaticFilesMetadata,
    uploadStaticFiles,
} from './static-files.js';
export type {
    BackendFile,
    DeployFile,
    StaticFileMetadata,
    StaticFilesUploadTarget,
    UploadOutput,
} from './static-files.js';
export { getDeployVersion } from './constants.js';
export type { BuildMetadata } from './constants.js';
export { syncTxtFiles } from './commands/sync-txt-files.js';
