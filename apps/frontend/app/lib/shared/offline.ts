import type { QueryClient } from "@tanstack/react-query";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import type {
	PersistedClient,
	Persister,
} from "@tanstack/react-query-persist-client";
import CryptoJS from "crypto-js";
import { clear, createStore, del, get, keys, set } from "idb-keyval";
import Cookies from "js-cookie";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import { FRONTEND_AUTH_COOKIE_NAME } from "./constants";
import { postMessageToServiceWorker } from "./service-worker";

export type OfflineCachePolicy = { offline?: "exclude" };

type OfflineQuery = {
	meta?: Record<string, unknown>;
	queryKey: readonly unknown[];
	state: { status: string };
};

type OfflineSession = {
	userId: string;
	namespace: string;
};

const OFFLINE_CACHE_BUSTER = "1";
const OFFLINE_SESSION_KEY = "active-session";
const OFFLINE_QUERY_PREFIX = "query-cache:";
export const offlineStore = createStore("ryot-offline", "cache");
let activeQueryClient: QueryClient | undefined;

const excludedQueryKeys = new Set([
	"entityTranslation",
	"presignedS3Urls",
	"userExports",
	"userImportsReports",
	"usersList",
]);

const getCookieNamespace = () => {
	const token = Cookies.get(FRONTEND_AUTH_COOKIE_NAME);
	return token ? CryptoJS.SHA256(token).toString() : undefined;
};

const getActiveSession = () =>
	get<OfflineSession>(OFFLINE_SESSION_KEY, offlineStore);

const getOfflineNamespace = async () =>
	getCookieNamespace() || (await getActiveSession())?.namespace;

const getQueryCacheKey = (namespace: string) =>
	`${OFFLINE_QUERY_PREFIX}${namespace}`;

const clearAllOfflineData = () => clear(offlineStore);

const clearStoredQueries = async () => {
	const storedKeys = await keys(offlineStore);
	await Promise.all(
		storedKeys
			.filter(
				(key): key is string =>
					typeof key === "string" && key.startsWith(OFFLINE_QUERY_PREFIX),
			)
			.map((key) => del(key, offlineStore)),
	);
};

const clearFitnessDraftState = () => {
	localStorage.removeItem("CurrentWorkout");
	localStorage.removeItem("CurrentWorkoutTimer");
	localStorage.removeItem("CurrentWorkoutStopwatch");
};

export const offlineCacheBuster = OFFLINE_CACHE_BUSTER;

export const shouldPersistQuery = (query: OfflineQuery) => {
	if (query.state.status !== "success") return false;
	if ((query.meta as OfflineCachePolicy | undefined)?.offline === "exclude")
		return false;
	return !query.queryKey.some(
		(key) => typeof key === "string" && excludedQueryKeys.has(key),
	);
};

export const offlinePersister: Persister = {
	persistClient: async (client: PersistedClient) => {
		const namespace = await getOfflineNamespace();
		if (!namespace) return;
		try {
			await set(getQueryCacheKey(namespace), client, offlineStore);
		} catch (error) {
			console.warn("Unable to persist the offline query cache", error);
		}
	},
	restoreClient: async () => {
		const namespace = await getOfflineNamespace();
		if (!namespace) return undefined;
		return get<PersistedClient>(getQueryCacheKey(namespace), offlineStore);
	},
	removeClient: async () => {
		const namespace = await getOfflineNamespace();
		if (namespace) await del(getQueryCacheKey(namespace), offlineStore);
	},
};

export const activateOfflineSession = async (userId: string) => {
	const namespace = getCookieNamespace();
	if (!namespace) return false;
	const activeSession = await getActiveSession();
	const didSwitchUser = Boolean(
		activeSession && activeSession.userId !== userId,
	);
	if (didSwitchUser) {
		clearFitnessDraftState();
		await clearAllOfflineData();
	} else if (activeSession?.namespace !== namespace) {
		await clearStoredQueries();
	}
	await set(OFFLINE_SESSION_KEY, { userId, namespace }, offlineStore);
	postMessageToServiceWorker({
		namespace,
		url: window.location.href,
		event: "activate-offline-session",
	});
	return didSwitchUser;
};

export const clearOfflineData = async () => {
	activeQueryClient?.clear();
	clearFitnessDraftState();
	await clearAllOfflineData();
	postMessageToServiceWorker({ event: "clear-offline-data" });
};

export const assertOnlineWrite = () => {
	if (!onlineManager.isOnline())
		throw new Error("Changes are unavailable while you are offline");
};

export const useOfflineStatus = () => {
	const isOnline = useSyncExternalStore(
		onlineManager.subscribe,
		() => onlineManager.isOnline(),
		() => true,
	);
	return { isOnline, isOffline: !isOnline };
};

export const useActivateOfflineSession = (userId: string) => {
	const queryClient = useQueryClient();
	const [state, setState] = useState({
		isActivated: false,
		didSwitchUser: false,
	});
	useEffect(() => {
		let isMounted = true;
		activeQueryClient = queryClient;
		setState({ isActivated: false, didSwitchUser: false });
		activateOfflineSession(userId)
			.then((didSwitchUser) => {
				if (isMounted) setState({ didSwitchUser, isActivated: true });
			})
			.catch((error) => {
				console.warn("Unable to activate the offline session", error);
				if (isMounted) setState({ isActivated: true, didSwitchUser: false });
			});
		return () => {
			isMounted = false;
			if (activeQueryClient === queryClient) activeQueryClient = undefined;
		};
	}, [queryClient, userId]);
	return state;
};

export const useCacheCurrentOfflineRoute = () => {
	const location = useLocation();
	useEffect(() => {
		postMessageToServiceWorker({
			url: window.location.href,
			event: "cache-offline-route",
		});
	}, [location.pathname, location.search]);
};
