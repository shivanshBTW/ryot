import { reactRouter } from "@react-router/dev/vite";
import { safeRoutes } from "safe-routes/vite";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), "");
	process.env.API_URL ||= env.API_URL;
	const remoteBackendUrl =
		process.env.REMOTE_BACKEND_URL || env.REMOTE_BACKEND_URL;
	return {
		server: {
			allowedHosts: true,
			host: process.env.FRONTEND_HOST,
			proxy: remoteBackendUrl
				? {
						"/backend": {
							changeOrigin: true,
							target: remoteBackendUrl,
						},
					}
				: undefined,
			port: process.env.FRONTEND_PORT
				? Number.parseInt(process.env.FRONTEND_PORT, 10)
				: undefined,
		},
		plugins: [
			reactRouter(),
			safeRoutes(),
			tsconfigPaths({ ignoreConfigErrors: true }),
			VitePWA({
				srcDir: "app",
				manifest: false,
				injectRegister: "script",
				filename: "entry.worker.ts",
				strategies: "injectManifest",
				devOptions: { enabled: true },
			}),
		],
	};
});
