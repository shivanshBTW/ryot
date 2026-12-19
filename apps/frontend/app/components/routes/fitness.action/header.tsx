import { Button, Divider, Group, SimpleGrid } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { sum } from "@ryot/ts-utils";
import { RESET } from "jotai/utils";
import { useNavigate } from "react-router";
import { $path } from "safe-routes";
import { displayWeightWithUnit } from "~/components/fitness/utils";
import {
	useApplicationEvents,
	useDeleteS3AssetMutation,
	useUserDetails,
	useUserUnitSystem,
} from "~/lib/shared/hooks";
import { useOfflineStatus } from "~/lib/shared/offline";
import { queryClient, queryFactory } from "~/lib/shared/react-query";
import { openConfirmationModal } from "~/lib/shared/ui-utils";
import { useCurrentWorkout } from "~/lib/state/fitness";
import {
	createFitnessDraft,
	removeLocalFitnessAsset,
	syncFitnessDraft,
} from "~/lib/state/fitness-drafts";
import {
	OnboardingTourStepTarget,
	useOnboardingTour,
} from "~/lib/state/onboarding-tour";
import { FitnessAction } from "~/lib/types";
import { NameAndOtherInputs } from "./miscellaneous";
import { RestTimer, WorkoutDurationTimer } from "./rest-timer";
import { StatDisplay } from "./stat-display-and-input";

interface HeaderProps {
	stopTimer: () => void;
	isWorkoutPaused: boolean;
	numberOfExercises: number;
	isSaveBtnLoading: boolean;
	toggleTimerDrawer: () => void;
	shouldDisplayFinishButton: boolean;
	shouldDisplayCancelButton: boolean;
	shouldDisplayWorkoutTimer: boolean;
	shouldDisplayReorderButton: boolean;
	setIsSaveBtnLoading: (value: boolean) => void;
	openReorderDrawer: (exerciseIdentifier: string | null) => void;
	setAssetsModalOpened: (value: string | null | undefined) => void;
	loaderData: {
		action: FitnessAction;
		isUpdatingWorkout: boolean;
		isCreatingTemplate: boolean;
	};
}

export function WorkoutHeader(props: HeaderProps) {
	const navigate = useNavigate();
	const events = useApplicationEvents();
	const unitSystem = useUserUnitSystem();
	const userDetails = useUserDetails();
	const { isOffline } = useOfflineStatus();
	const deleteS3AssetMutation = useDeleteS3AssetMutation();
	const { advanceOnboardingTourStep } = useOnboardingTour();
	const [currentWorkout, setCurrentWorkout] = useCurrentWorkout();

	if (!currentWorkout) return null;

	const saveWorkout = async (syncImmediately: boolean) => {
		props.setIsSaveBtnLoading(true);
		advanceOnboardingTourStep();
		await new Promise((resolve) => setTimeout(resolve, 1000));
		for (const exercise of currentWorkout.exercises)
			queryClient.removeQueries({
				queryKey: queryFactory.fitness.userExerciseDetails(exercise.exerciseId)
					.queryKey,
			});
		props.stopTimer();
		try {
			const draft = await createFitnessDraft(
				userDetails.id,
				currentWorkout,
				props.loaderData.isCreatingTemplate,
			);
			setCurrentWorkout(RESET);
			if (!syncImmediately) {
				notifications.show({
					color: "green",
					title: "Saved on this device",
					message: "Open Fitness drafts to sync it when you are online.",
				});
				navigate("/fitness/drafts");
				return;
			}
			try {
				const result = await syncFitnessDraft(draft);
				if (props.loaderData.action === FitnessAction.LogWorkout)
					events.createWorkout();
				navigate(
					$path("/fitness/:entity/:id", {
						id: result.entityId,
						entity: result.entity,
					}),
				);
			} catch (error) {
				notifications.show({
					color: "red",
					title: "Saved locally, but not synchronized",
					message: error instanceof Error ? error.message : String(error),
				});
				navigate("/fitness/drafts");
			}
		} catch (error) {
			notifications.show({
				color: "red",
				message: `Error while saving workout: ${String(error)}`,
			});
			props.setIsSaveBtnLoading(false);
		}
	};

	const confirmSave = (syncImmediately: boolean) => {
		if (!currentWorkout.name) {
			notifications.show({
				color: "red",
				message: `Please give a name to the ${
					props.loaderData.isCreatingTemplate ? "template" : "workout"
				}`,
			});
			return;
		}
		openConfirmationModal(
			syncImmediately
				? props.loaderData.isCreatingTemplate
					? "Only sets that have data will added. Are you sure you want to save this template?"
					: "Only sets marked as confirmed will be recorded. Are you sure you want to finish this workout?"
				: "Save this as a completed draft on this device? You can synchronize it later.",
			() => saveWorkout(syncImmediately),
		);
	};

	return (
		<>
			<NameAndOtherInputs
				isCreatingTemplate={props.loaderData.isCreatingTemplate}
				openAssetsModal={() => props.setAssetsModalOpened(null)}
			/>
			<Group>
				<WorkoutDurationTimer
					isWorkoutPaused={props.isWorkoutPaused}
					isUpdatingWorkout={props.loaderData.isUpdatingWorkout}
					isCreatingTemplate={props.loaderData.isCreatingTemplate}
				/>
				<StatDisplay
					name="Exercises"
					value={
						props.loaderData.isCreatingTemplate
							? props.numberOfExercises.toString()
							: `${
									currentWorkout.exercises
										.map((e) => e.sets.every((s) => s.confirmedAt))
										.filter(Boolean).length
								}/${props.numberOfExercises}`
					}
				/>
				<StatDisplay
					name="Weight"
					value={`${displayWeightWithUnit(
						unitSystem,
						sum(
							currentWorkout.exercises
								.flatMap((e) => e.sets)
								.flatMap((s) =>
									props.loaderData.isCreatingTemplate || s.confirmedAt
										? Number(s.statistic.reps || 0) *
											Number(s.statistic.weight || 0)
										: 0,
								),
						).toFixed(),
					)}`}
				/>
				<StatDisplay
					name="Sets"
					value={sum(
						currentWorkout.exercises
							.flatMap((e) => e.sets)
							.flatMap((s) =>
								props.loaderData.isCreatingTemplate || s.confirmedAt ? 1 : 0,
							),
					).toString()}
				/>
			</Group>
			<Divider />
			<SimpleGrid
				cols={
					Number(props.shouldDisplayWorkoutTimer) +
					Number(props.shouldDisplayReorderButton) +
					Number(props.shouldDisplayFinishButton) +
					Number(props.shouldDisplayFinishButton && !isOffline) +
					Number(props.shouldDisplayCancelButton)
				}
			>
				{props.shouldDisplayWorkoutTimer ? (
					<Button
						radius="md"
						color="orange"
						variant="subtle"
						size="compact-sm"
						onClick={props.toggleTimerDrawer}
					>
						<RestTimer />
					</Button>
				) : null}
				{props.shouldDisplayReorderButton ? (
					<Button
						radius="md"
						color="blue"
						variant="subtle"
						size="compact-sm"
						onClick={() => props.openReorderDrawer(null)}
					>
						Reorder
					</Button>
				) : null}
				{props.shouldDisplayFinishButton ? (
					<Button
						radius="md"
						color="green"
						variant="subtle"
						size="compact-sm"
						loading={props.isSaveBtnLoading}
						disabled={props.isWorkoutPaused}
						className={OnboardingTourStepTarget.FinishWorkout}
						onClick={() => confirmSave(!isOffline)}
					>
						{props.loaderData.isCreatingTemplate ||
						props.loaderData.isUpdatingWorkout
							? "Save"
							: "Finish"}
					</Button>
				) : null}
				{props.shouldDisplayFinishButton && !isOffline ? (
					<Button
						radius="md"
						color="teal"
						variant="subtle"
						size="compact-sm"
						loading={props.isSaveBtnLoading}
						disabled={props.isWorkoutPaused}
						onClick={() => confirmSave(false)}
					>
						Save on device
					</Button>
				) : null}
				{props.shouldDisplayCancelButton ? (
					<Button
						radius="md"
						color="red"
						variant="subtle"
						size="compact-sm"
						onClick={() => {
							if (
								isOffline &&
								(currentWorkout.locallyUploadedAssetKeys || []).length > 0
							) {
								notifications.show({
									color: "yellow",
									message:
										"Reconnect before discarding media already uploaded during an earlier sync attempt.",
								});
								return;
							}
							openConfirmationModal(
								`Are you sure you want to cancel this ${
									props.loaderData.isCreatingTemplate ? "template" : "workout"
								}?`,
								async () => {
									await Promise.all([
										...(isOffline
											? []
											: [
													...currentWorkout.images,
													...currentWorkout.videos,
													...currentWorkout.exercises.flatMap((exercise) => [
														...exercise.images,
														...exercise.videos,
													]),
												].map((asset) =>
													deleteS3AssetMutation.mutateAsync(asset),
												)),
										...(currentWorkout.localAssets || []).map((asset) =>
											removeLocalFitnessAsset(asset.id),
										),
									]);
									navigate($path("/"), { replace: true });
									setCurrentWorkout(RESET);
								},
							);
						}}
					>
						Cancel
					</Button>
				) : null}
			</SimpleGrid>
			<Divider />
		</>
	);
}
