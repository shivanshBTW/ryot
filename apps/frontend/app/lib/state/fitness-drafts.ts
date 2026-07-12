import {
	CreateOrUpdateUserWorkoutDocument,
	CreateOrUpdateUserWorkoutTemplateDocument,
	DeleteS3ObjectDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { onlineManager } from "@tanstack/react-query";
import { del, get, keys, set } from "idb-keyval";
import { useCallback, useEffect, useState } from "react";
import { v4 as randomUUID } from "uuid";
import { offlineStore } from "~/lib/shared/offline";
import {
	clientGqlService,
	queryClient,
	queryFactory,
} from "~/lib/shared/react-query";
import { clientSideFileUpload } from "~/lib/shared/ui-utils";
import { FitnessEntity } from "~/lib/types";
import {
	currentWorkoutToCreateWorkoutInput,
	type InProgressWorkout,
	type LocalFitnessAssetReference,
} from "./fitness";

export type FitnessDraftStatus = "pending" | "syncing" | "failed";

export type FitnessDraft = {
	id: string;
	userId: string;
	createdAt: string;
	updatedAt: string;
	workout: InProgressWorkout;
	status: FitnessDraftStatus;
	entity: FitnessEntity;
	error?: string;
	lastSyncAttemptAt?: string;
	uploadedAssetKeys: Record<string, string>;
};

type StoredFitnessAsset = {
	userId: string;
	file: File;
};

const DRAFT_PREFIX = "fitness-draft:";
const ASSET_PREFIX = "fitness-asset:";
const FITNESS_DRAFTS_CHANGED_EVENT = "fitness-drafts-changed";

const getDraftKey = (userId: string, draftId: string) =>
	`${DRAFT_PREFIX}${userId}:${draftId}`;

const getAssetKey = (assetId: string) => `${ASSET_PREFIX}${assetId}`;

const notifyDraftsChanged = () =>
	window.dispatchEvent(new Event(FITNESS_DRAFTS_CHANGED_EVENT));

const saveDraft = async (draft: FitnessDraft) => {
	draft.updatedAt = new Date().toISOString();
	await set(getDraftKey(draft.userId, draft.id), draft, offlineStore);
	notifyDraftsChanged();
};

export const storeLocalFitnessAsset = async (input: {
	file: File;
	userId: string;
	maxFileSizeMb: number;
	mediaType: "image" | "video";
	targetExerciseIdentifier?: string;
}) => {
	const maximumSize = input.maxFileSizeMb * 1024 * 1024;
	if (input.file.size > maximumSize)
		throw new Error(`Files must be smaller than ${input.maxFileSizeMb} MB`);
	const estimate = await navigator.storage?.estimate();
	if (
		estimate?.quota &&
		estimate.usage !== undefined &&
		estimate.quota - estimate.usage < input.file.size
	)
		throw new Error("There is not enough device storage for this file");
	await navigator.storage?.persist?.();
	const reference: LocalFitnessAssetReference = {
		id: randomUUID(),
		name: input.file.name,
		size: input.file.size,
		mimeType: input.file.type,
		mediaType: input.mediaType,
		targetExerciseIdentifier: input.targetExerciseIdentifier,
	};
	await set(
		getAssetKey(reference.id),
		{ file: input.file, userId: input.userId } satisfies StoredFitnessAsset,
		offlineStore,
	);
	return reference;
};

export const removeLocalFitnessAsset = (assetId: string) =>
	del(getAssetKey(assetId), offlineStore);

export const getLocalFitnessAssetFile = async (assetId: string) =>
	(await get<StoredFitnessAsset>(getAssetKey(assetId), offlineStore))?.file;

export const createFitnessDraft = async (
	userId: string,
	workout: InProgressWorkout,
	isCreatingTemplate: boolean,
) => {
	const completedAt = new Date().toISOString();
	const completedWorkout: InProgressWorkout = {
		...structuredClone(workout),
		endTime: completedAt,
		ownerUserId: userId,
		durations: workout.durations.map((duration) => ({
			...duration,
			to: duration.to || completedAt,
		})),
	};
	const draft: FitnessDraft = {
		userId,
		workout: completedWorkout,
		id: randomUUID(),
		status: "pending",
		createdAt: completedAt,
		updatedAt: completedAt,
		uploadedAssetKeys: {},
		entity: isCreatingTemplate
			? FitnessEntity.Templates
			: FitnessEntity.Workouts,
	};
	await saveDraft(draft);
	return draft;
};

export const getFitnessDrafts = async (userId: string) => {
	const allKeys = await keys(offlineStore);
	const draftKeys = allKeys.filter(
		(key): key is string =>
			typeof key === "string" && key.startsWith(`${DRAFT_PREFIX}${userId}:`),
	);
	const drafts = await Promise.all(
		draftKeys.map((key) => get<FitnessDraft>(key, offlineStore)),
	);
	return drafts
		.filter((draft): draft is FitnessDraft => Boolean(draft))
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
};

const removeDraftAndAssets = async (draft: FitnessDraft) => {
	await Promise.all([
		del(getDraftKey(draft.userId, draft.id), offlineStore),
		...(draft.workout.localAssets || []).map((asset) =>
			removeLocalFitnessAsset(asset.id),
		),
	]);
	notifyDraftsChanged();
};

export const discardFitnessDraft = async (draft: FitnessDraft) => {
	const uploadedKeys = [
		...Object.values(draft.uploadedAssetKeys),
		...(draft.workout.locallyUploadedAssetKeys || []),
	];
	if (uploadedKeys.length > 0 && !onlineManager.isOnline())
		throw new Error("Reconnect before discarding uploaded workout media");
	for (const [assetId, key] of Object.entries(draft.uploadedAssetKeys)) {
		await clientGqlService.request(DeleteS3ObjectDocument, { key });
		delete draft.uploadedAssetKeys[assetId];
		await saveDraft(draft);
	}
	for (const key of draft.workout.locallyUploadedAssetKeys || []) {
		await clientGqlService.request(DeleteS3ObjectDocument, { key });
		draft.workout.locallyUploadedAssetKeys = (
			draft.workout.locallyUploadedAssetKeys || []
		).filter((item) => item !== key);
		await saveDraft(draft);
	}
	await removeDraftAndAssets(draft);
};

export const takeFitnessDraftForEditing = async (draft: FitnessDraft) => {
	const reopenedAt = new Date().toISOString();
	const workout = structuredClone(draft.workout);
	workout.locallyUploadedAssetKeys ||= [];
	const pendingLocalAssets: LocalFitnessAssetReference[] = [];
	for (const asset of workout.localAssets || []) {
		const uploadedKey = draft.uploadedAssetKeys[asset.id];
		if (!uploadedKey) {
			pendingLocalAssets.push(asset);
			continue;
		}
		const exercise = asset.targetExerciseIdentifier
			? workout.exercises.find(
					(item) => item.identifier === asset.targetExerciseIdentifier,
				)
			: undefined;
		const destination = exercise || workout;
		if (asset.mediaType === "image") destination.images.push(uploadedKey);
		else destination.videos.push(uploadedKey);
		workout.locallyUploadedAssetKeys.push(uploadedKey);
		await removeLocalFitnessAsset(asset.id);
	}
	await del(getDraftKey(draft.userId, draft.id), offlineStore);
	notifyDraftsChanged();
	return {
		...workout,
		endTime: undefined,
		localAssets: pendingLocalAssets,
		durations: [
			...workout.durations,
			...(draft.entity === FitnessEntity.Workouts
				? [{ from: reopenedAt }]
				: []),
		],
	};
};

const uploadDraftAssets = async (draft: FitnessDraft) => {
	for (const asset of draft.workout.localAssets || []) {
		if (draft.uploadedAssetKeys[asset.id]) continue;
		const file = await getLocalFitnessAssetFile(asset.id);
		if (!file) throw new Error(`The local file "${asset.name}" is missing`);
		const key = await clientSideFileUpload(file, "workouts");
		draft.uploadedAssetKeys[asset.id] = key;
		await saveDraft(draft);
	}
};

const workoutWithUploadedAssets = (draft: FitnessDraft) => {
	const workout = structuredClone(draft.workout);
	for (const asset of workout.localAssets || []) {
		const key = draft.uploadedAssetKeys[asset.id];
		if (!key)
			throw new Error(`The local file "${asset.name}" was not uploaded`);
		const exercise = asset.targetExerciseIdentifier
			? workout.exercises.find(
					(item) => item.identifier === asset.targetExerciseIdentifier,
				)
			: undefined;
		const destination = exercise || workout;
		if (asset.mediaType === "image") destination.images.push(key);
		else destination.videos.push(key);
	}
	workout.localAssets = [];
	return workout;
};

export const syncFitnessDraft = async (draft: FitnessDraft) => {
	if (!onlineManager.isOnline()) throw new Error("Reconnect before syncing");
	draft.status = "syncing";
	draft.error = undefined;
	draft.lastSyncAttemptAt = new Date().toISOString();
	await saveDraft(draft);
	try {
		await uploadDraftAssets(draft);
		const workout = workoutWithUploadedAssets(draft);
		const isTemplate = draft.entity === FitnessEntity.Templates;
		const input = currentWorkoutToCreateWorkoutInput(workout, isTemplate);
		const entityId = isTemplate
			? await clientGqlService
					.request(CreateOrUpdateUserWorkoutTemplateDocument, input)
					.then((data) => data.createOrUpdateUserWorkoutTemplate)
			: await clientGqlService
					.request(CreateOrUpdateUserWorkoutDocument, input)
					.then((data) => data.createOrUpdateUserWorkout);
		await removeDraftAndAssets(draft);
		await queryClient.invalidateQueries({
			queryKey: queryFactory.fitness._def,
		});
		return { entityId, entity: draft.entity };
	} catch (error) {
		draft.status = "failed";
		draft.error = error instanceof Error ? error.message : String(error);
		await saveDraft(draft);
		throw error;
	}
};

export const useFitnessDrafts = (userId: string) => {
	const [drafts, setDrafts] = useState<FitnessDraft[]>([]);
	const refresh = useCallback(() => {
		getFitnessDrafts(userId).then(setDrafts);
	}, [userId]);
	useEffect(() => {
		refresh();
		window.addEventListener(FITNESS_DRAFTS_CHANGED_EVENT, refresh);
		return () =>
			window.removeEventListener(FITNESS_DRAFTS_CHANGED_EVENT, refresh);
	}, [refresh]);
	return { drafts, refresh };
};
