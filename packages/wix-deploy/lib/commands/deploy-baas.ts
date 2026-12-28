/**
 * jay-stack run wix-deploy/deploy-baas
 *
 * Deploys the dist/ folder to Wix BaaS using direct REST API calls.
 * Uploads ALL files including node_modules/.
 *
 * Reads appId from wix.config.json and auth from ~/.wix/auth/.
 */

import { makeCliCommand, CONSOLE_CONTEXT } from '@jay-framework/fullstack-component';
import type { ConsoleContext } from '@jay-framework/fullstack-component';
import {
    createWixManageClient,
    createAppDeployment,
    completeAppDeployment,
    getLatestProductionVersion,
    createComponentsOverride,
    releaseBaas,
} from '../wix-manage-api.js';
import {
    collectFiles,
    toBackendFiles,
    toStaticFilesMetadata,
    uploadStaticFiles,
} from '../static-files.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

interface DeployBaasInput {
    dryRun?: boolean;
}

const BACKEND_WORKER_COMPONENT_ID = 'ed5f3d0e-7b79-4717-9c00-c4cd7bbbe906';

export const deployBaas = makeCliCommand('deploy-baas')
    .withServices(CONSOLE_CONTEXT)
    .withHandler(async (input: DeployBaasInput, ctx: ConsoleContext) => {
        const distDir = path.resolve(ctx.projectRoot, 'dist');
        const dryRun = input.dryRun || false;

        if (!fs.existsSync(distDir)) {
            ctx.error('dist/ not found. Run wix-deploy/build-entry first.');
            return { success: false };
        }

        // Read appId + siteId from wix.config.json
        const wixConfigPath = path.join(ctx.projectRoot, 'wix.config.json');
        if (!fs.existsSync(wixConfigPath)) {
            ctx.error('wix.config.json not found.');
            return { success: false };
        }
        const wixConfig = JSON.parse(fs.readFileSync(wixConfigPath, 'utf8'));
        const appId = wixConfig.appId;
        const siteId = wixConfig.siteId;

        // Load auth — prefer OAuth token from ~/.wix/auth/, refresh if expired
        const os = await import('node:os');
        const accountPath = path.join(os.homedir(), '.wix', 'auth', 'account.json');
        if (!fs.existsSync(accountPath)) {
            ctx.error('No auth found. Run `wix login` first.');
            return { success: false };
        }
        const authData = JSON.parse(fs.readFileSync(accountPath, 'utf8'));
        let accessToken = authData.accessToken;

        // Check if token is expired and refresh
        const issuedAt = authData.issuedAt * 1000; // epoch seconds → ms
        const expiresAt = issuedAt + authData.expiresIn * 1000;
        if (Date.now() > expiresAt - 60_000) {
            // 1 min buffer
            ctx.log('Access token expired, refreshing...');
            const refreshResponse = await fetch('https://manage.wix.com/oauth2/token', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-XSRF-TOKEN': 'nocheck',
                    Cookie: 'XSRF-TOKEN=nocheck',
                },
                body: JSON.stringify({
                    clientId: '6f95cec8-3e98-48b9-b4e5-1fb92fcd9973',
                    grantType: 'refresh_token',
                    refreshToken: authData.refreshToken,
                }),
            });
            if (!refreshResponse.ok) {
                ctx.error(
                    `Token refresh failed: ${refreshResponse.status}. Run \`wix login\` again.`,
                );
                return { success: false };
            }
            const tokenData = (await refreshResponse.json()) as any;
            accessToken = tokenData.access_token;
            // Update stored token
            authData.accessToken = accessToken;
            authData.issuedAt = Math.floor(Date.now() / 1000);
            authData.expiresIn = tokenData.expires_in;
            fs.writeFileSync(accountPath, JSON.stringify(authData, null, 2));
            ctx.log('Token refreshed');
        }

        const manageClient = createWixManageClient(accessToken);

        const frontendDir = ctx.build.frontend;
        const serverDir = distDir;

        const clientFiles = fs.existsSync(frontendDir) ? collectFiles(frontendDir) : [];
        const serverFiles = collectFiles(serverDir);
        const files = [...clientFiles, ...serverFiles];
        const totalSize = files.reduce((sum, f) => sum + f.size, 0);
        ctx.log(
            `${clientFiles.length} client + ${serverFiles.length} server files (${(totalSize / 1024 / 1024).toFixed(1)} MB)`,
        );

        if (dryRun) {
            for (const f of files) {
                ctx.log(`  ${f.path} (${(f.size / 1024).toFixed(1)} KB)`);
            }
            return { success: true, fileCount: files.length, totalSize };
        }

        ctx.log('Creating deployment...');
        const deployData = await createAppDeployment(
            manageClient,
            appId,
            toStaticFilesMetadata(clientFiles),
        );

        const appDeployment = deployData.appDeployment;
        const uploadToken = deployData.uploadAuthToken;

        try {
            await uploadStaticFiles(clientFiles, deployData, ctx);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.error(`${message}. Nothing was released.`);
            return { success: false };
        }

        ctx.log('Uploading server files...');
        const completeData = await completeAppDeployment(
            manageClient,
            appId,
            appDeployment,
            toBackendFiles(serverFiles),
            uploadToken,
        );

        const completedDeployment = completeData.appDeployment || {};
        const deploymentId = appDeployment?.id;
        const deploymentBaseUrl =
            completedDeployment.deploymentBaseUrl || appDeployment?.deploymentBaseUrl || '';
        ctx.log(`Deployment uploaded. Base URL: ${deploymentBaseUrl}`);

        let appVersion = 0;
        try {
            appVersion = await getLatestProductionVersion(manageClient, appId);
        } catch {
            /* first deployment */
        }

        ctx.log('Registering + releasing...');
        const overrideId = crypto.randomUUID();

        await createComponentsOverride(manageClient, {
            appId,
            appVersion,
            externalId: appId,
            id: overrideId,
            modifiedComponents: [
                {
                    componentId: BACKEND_WORKER_COMPONENT_ID,
                    type: 'BACKEND_WORKER',
                    data: {
                        backendWorker: {
                            deploymentId,
                            deploymentUrl: deploymentBaseUrl,
                        },
                    },
                },
            ],
        });

        const releaseData = await releaseBaas(manageClient, appId, overrideId);
        const releaseUrl = releaseData.releaseBaseUrl || deploymentBaseUrl;
        ctx.log(`Released → ${releaseUrl}`);

        return { success: true, deploymentId, baseUrl: releaseUrl };
    });
