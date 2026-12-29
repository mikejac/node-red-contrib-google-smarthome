/**
 * node-red-contrib-google-smarthome
 * Copyright (C) 2026 Claudio Chimera, Andreas Schuster and others.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert/strict';
import { mock } from 'node:test';
import { JWT } from 'google-auth-library';
import helper from 'node-red-node-test-helper';

import Auth from '../lib/Auth';
import HttpActions from '../lib/HttpActions';
import type { GoogleSmartHome } from '../lib/SmartHome';
import DeviceNode from '../devices/device';
import GoogleSmartHomeNode from '../google-smarthome';
import MgmtNode from '../google-mgmt';

helper.init(require.resolve('node-red'));

const flowPath = path.join(__dirname, 'device_flow.json');
const flow = JSON.parse(fs.readFileSync(flowPath, 'utf-8'));

describe('HTTP servers', function () {
    before(async function () {
        helper.settings({ userDir: '/tmp' });
        await new Promise<void>((resolve) => helper.startServer(resolve));

        await helper.load([GoogleSmartHomeNode, MgmtNode, DeviceNode], flow);
    });

    after(async function () {
        await helper.unload();
        await new Promise<void>((resolve) => helper.stopServer(resolve));
    });

    describe('Cloud HTTP Server', function () {
        it('/check should respond with "SUCCESS"', async function () {
            const url = 'http://localhost:3801/check';
            const res = await fetch(url);
            const body = await res.text();

            assert.equal(res.status, 200);
            assert.match(body, /SUCCESS - Cloud fulfillment HTTP server is reachable/);
        });
    });

    describe('Local fulfillment HTTP Server', function () {
        it('/check should respond with "SUCCESS"', async function () {
            const url = 'http://localhost:3802/check';
            const res = await fetch(url);
            const body = await res.text();

            assert.equal(res.status, 200);
            assert.match(body, /SUCCESS - Local fulfillment HTTP server is reachable/);
        });
    });
});

describe('Home Graph', function () {
    it('requests to Home Graph are being made without warnings', async function () {
        // Temporary folder to store the JWT key
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homegraph-'));
        const file = path.join(dir, 'key.json');
        
        // Create simplified GoogleSmartHome object so we don't have to start the full Node-RED server
        const smarthome = {
            _jwtKeyFile: file,
            IsHttpServerRunning: () => true,
            debug: () => undefined,
            error: assert.fail,
        } as unknown as GoogleSmartHome;

        // Mock console to capture warning messages
        const warnings: string[] = [];
        const warn = mock.method(console, 'warn', (message: string) => warnings.push(message));

        // Helper function to wait for HTTP requests being made (done by the mocked request() method in the JWT class)
        let onRequest: () => void;
        function waitForRequest(action: () => void): Promise<void> {
            return new Promise((resolve, reject) => {
                onRequest = resolve;
                smarthome.error = reject;
                action();
            });
        }

        // Mock request() method of the JWT class to not actually make HTTP requests, but store the URLs being called
        const requests = new Map<string, JWT>();
        const request = mock.method(JWT.prototype, 'request', function (this: JWT, { url }: { url: URL }) {
            requests.set(new URL(url).pathname, this);
            onRequest();
            return Promise.resolve({});
        });

        try {
            // Instantiate our classes
            smarthome.auth = new Auth(smarthome);
            smarthome.auth.isAccountLinked = () => true;
            const actions = new HttpActions(smarthome);

            // Create temporary JWT key file
            fs.writeFileSync(file, JSON.stringify({
                type: 'service_account',
                client_email: 'test@example.org',
                private_key: 'test-key',
            }));

            // Try to load JWT key
            smarthome.auth.loadJwtKeyFile('key.json', dir);

            // Call reportState and requestSync (and wait for their HTTP requests)
            await waitForRequest(() => actions.reportState('lamp', { on: true }));
            await waitForRequest(() => actions.requestSync());
            
            // --- Verify reults ---
            
            // Check if there are no warnings
            assert.strictEqual(warnings.length, 0, 'There must be no console warnings');
            
            // Check if both requests were made
            assert.ok(requests.get('/v1/devices:reportStateAndNotification'));
            assert.ok(requests.get('/v1/devices:requestSync'));
        } finally {
            request.mock.restore();
            warn.mock.restore();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
