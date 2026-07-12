/// <reference lib="WebWorker" />

import { clear, createStore, del, get } from "idb-keyval";
import { match } from "ts-pattern";
import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { ExpirationPlugin } from "workbox-expiration";
import { cleanupOutdatedCaches, precacheAndRoute } from "workbox-precaching";
import { registerRoute, setCatchHandler } from "workbox-routing";
import { NetworkFirst, StaleWhileRevalidate } from "workbox-strategies";
import type {
	AppServiceWorkerMessageData,
	AppServiceWorkerNotificationData,
	AppServiceWorkerNotificationTag,
} from "~/lib/types";

declare let clients: Clients;
declare let self: ServiceWorkerGlobalScope;

type OfflineSession = { userId: string; namespace: string };

const OFFLINE_SESSION_KEY = "active-session";
const CACHE_VERSION = "v1";
const IMAGE_CACHE_PREFIX = "ryot-images-";
const ROUTE_CACHE_PREFIX = "ryot-routes-";
const offlineStore = createStore("ryot-offline", "cache");
const imageStrategies = new Map<string, StaleWhileRevalidate>();
const routeStrategies = new Map<string, NetworkFirst>();

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

const logger = {
	debug: (...args: unknown[]) => console.debug("[SW]", ...args),
};

const getOfflineSession = () =>
	get<OfflineSession>(OFFLINE_SESSION_KEY, offlineStore);

const clearRuntimeCaches = async (activeNamespace?: string) => {
	const cacheNames = await caches.keys();
	const activeCacheNames = new Set(
		activeNamespace
			? [
					`${IMAGE_CACHE_PREFIX}${CACHE_VERSION}-${activeNamespace}`,
					`${ROUTE_CACHE_PREFIX}${CACHE_VERSION}-${activeNamespace}`,
				]
			: [],
	);
	await Promise.all(
		cacheNames
			.filter(
				(cacheName) =>
					(cacheName.startsWith(IMAGE_CACHE_PREFIX) ||
						cacheName.startsWith(ROUTE_CACHE_PREFIX)) &&
					!activeCacheNames.has(cacheName),
			)
			.map((cacheName) => caches.delete(cacheName)),
	);
};

const getRouteStrategy = (namespace: string) => {
	const cacheName = `${ROUTE_CACHE_PREFIX}${CACHE_VERSION}-${namespace}`;
	let strategy = routeStrategies.get(cacheName);
	if (!strategy) {
		strategy = new NetworkFirst({
			cacheName,
			networkTimeoutSeconds: 4,
			plugins: [
				{
					cacheWillUpdate: ({ response }) =>
						Promise.resolve(
							response.status === 200 && !response.redirected ? response : null,
						),
				},
				new ExpirationPlugin({ maxEntries: 100, purgeOnQuotaError: true }),
			],
		});
		routeStrategies.set(cacheName, strategy);
	}
	return strategy;
};

const getImageStrategy = (namespace: string) => {
	const cacheName = `${IMAGE_CACHE_PREFIX}${CACHE_VERSION}-${namespace}`;
	let strategy = imageStrategies.get(cacheName);
	if (!strategy) {
		strategy = new StaleWhileRevalidate({
			cacheName,
			plugins: [
				new CacheableResponsePlugin({ statuses: [0, 200] }),
				new ExpirationPlugin({ maxEntries: 500, purgeOnQuotaError: true }),
			],
		});
		imageStrategies.set(cacheName, strategy);
	}
	return strategy;
};

const isOfflineRoute = (url: URL) => {
	const excludedPrefixes = [
		"/api",
		"/auth",
		"/settings",
		"/two-factor",
		"/change-password",
	];
	if (excludedPrefixes.some((prefix) => url.pathname.startsWith(prefix)))
		return false;
	return (
		url.pathname === "/" ||
		["/analytics", "/calendar", "/collections", "/fitness", "/media"].some(
			(prefix) => url.pathname.startsWith(prefix),
		)
	);
};

const cacheOfflineRoute = async (
	event: ExtendableEvent,
	namespace: string,
	urlValue: string,
) => {
	const url = new URL(urlValue);
	if (url.origin !== self.location.origin || !isOfflineRoute(url)) return;
	await getRouteStrategy(namespace).handle({
		event,
		request: new Request(url, { credentials: "include" }),
	});
};

registerRoute(
	({ request, url }) =>
		request.method === "GET" &&
		url.origin === self.location.origin &&
		url.pathname === "/api/logout",
	async ({ request }) => {
		await Promise.all([clear(offlineStore), clearRuntimeCaches()]);
		return fetch(request);
	},
);

registerRoute(
	({ request, url }) =>
		request.method === "GET" &&
		url.origin === self.location.origin &&
		isOfflineRoute(url) &&
		(request.mode === "navigate" || url.pathname.endsWith(".data")),
	async (options) => {
		const session = await getOfflineSession();
		if (!session) return fetch(options.request);
		return getRouteStrategy(session.namespace).handle(options);
	},
);

registerRoute(
	({ request, url }) =>
		request.method === "GET" &&
		request.destination === "image" &&
		["http:", "https:"].includes(url.protocol),
	async (options) => {
		const session = await getOfflineSession();
		if (!session) return fetch(options.request);
		return getImageStrategy(session.namespace).handle(options);
	},
);

setCatchHandler(async ({ request }) => {
	if (request.destination === "document") {
		const response = await caches.match("/offline.html");
		if (response) return response;
	}
	return Response.error();
});

self.addEventListener("install", (event) => {
	event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	if (event.notification.data) {
		logger.debug("Received notification data", event.notification.data);
		const data = event.notification.data as AppServiceWorkerNotificationData;
		match(data.event)
			.with("open-link", () => {
				const urlToOpen = data.link;
				if (!urlToOpen) return;
				event.waitUntil(
					clients
						.matchAll({ type: "window", includeUncontrolled: true })
						.then((clientList) => {
							for (let i = 0; i < clientList.length; i++) {
								const client = clientList[i];
								if (client.url === urlToOpen && "focus" in client)
									return client.focus();
							}
							if (clients.openWindow) return clients.openWindow(urlToOpen);
						}),
				);
			})
			.exhaustive();
	}
});

self.addEventListener("message", (event) => {
	const data = event.data as AppServiceWorkerMessageData;
	logger.debug("Received message", data);
	match(data)
		.with({ event: "activate-offline-session" }, (message) => {
			event.waitUntil(
				clearRuntimeCaches(message.namespace).then(() =>
					cacheOfflineRoute(event, message.namespace, message.url),
				),
			);
		})
		.with({ event: "cache-offline-route" }, (message) => {
			event.waitUntil(
				getOfflineSession().then((session) =>
					session
						? cacheOfflineRoute(event, session.namespace, message.url)
						: undefined,
				),
			);
		})
		.with({ event: "clear-offline-data" }, () => {
			event.waitUntil(
				Promise.all([
					del(OFFLINE_SESSION_KEY, offlineStore),
					clearRuntimeCaches(),
				]),
			);
		})
		.with({ event: "remove-timer-completed-notification" }, () => {
			self.registration.getNotifications().then((notifications) => {
				for (const notification of notifications) {
					const tag = notification.tag as AppServiceWorkerNotificationTag;
					if (tag === "timer-completed") notification.close();
				}
			});
		})
		.exhaustive();
});
