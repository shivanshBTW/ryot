import {
	Alert,
	Anchor,
	Badge,
	Button,
	Container,
	Group,
	Paper,
	Stack,
	Text,
	Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { $path } from "safe-routes";
import { dayjsLib } from "~/lib/shared/date-utils";
import { useUserDetails } from "~/lib/shared/hooks";
import { useOfflineStatus } from "~/lib/shared/offline";
import { openConfirmationModal } from "~/lib/shared/ui-utils";
import {
	useCurrentWorkout,
	useCurrentWorkoutStopwatchAtom,
	useCurrentWorkoutTimerAtom,
} from "~/lib/state/fitness";
import {
	discardFitnessDraft,
	syncFitnessDraft,
	takeFitnessDraftForEditing,
	useFitnessDrafts,
} from "~/lib/state/fitness-drafts";
import { FitnessEntity } from "~/lib/types";

export const meta = () => [{ title: "Fitness drafts | Ryot" }];

export default function Page() {
	const navigate = useNavigate();
	const userDetails = useUserDetails();
	const { isOffline } = useOfflineStatus();
	const [busyDraftId, setBusyDraftId] = useState<string>();
	const [currentWorkout, setCurrentWorkout] = useCurrentWorkout();
	const [, setTimer] = useCurrentWorkoutTimerAtom();
	const [, setStopwatch] = useCurrentWorkoutStopwatchAtom();
	const { drafts } = useFitnessDrafts(userDetails.id);

	return (
		<Container size="sm">
			<Stack>
				<Title>Fitness drafts</Title>
				<Text c="dimmed">
					Completed workouts and templates stay on this device until you
					synchronize or discard them. Reconnecting never submits them
					automatically.
				</Text>
				{isOffline ? (
					<Alert color="yellow" title="Synchronization is unavailable offline">
						You can review or discard local-only drafts now. Reconnect to sync.
					</Alert>
				) : null}
				{drafts.length === 0 ? (
					<Paper withBorder p="lg">
						<Text ta="center" c="dimmed">
							There are no completed fitness drafts on this device.
						</Text>
					</Paper>
				) : null}
				{drafts.map((draft) => {
					const isBusy = busyDraftId === draft.id;
					const isTemplate = draft.entity === FitnessEntity.Templates;
					return (
						<Paper withBorder p="md" key={draft.id}>
							<Stack gap="xs">
								<Group justify="space-between">
									<Text fw={600}>{draft.workout.name}</Text>
									<Badge color={draft.status === "failed" ? "red" : "orange"}>
										{draft.status === "failed" ? "Sync failed" : "Pending"}
									</Badge>
								</Group>
								<Text size="sm" c="dimmed">
									{isTemplate ? "Template" : "Workout"} ·{" "}
									{draft.workout.exercises.length}{" "}
									{draft.workout.exercises.length === 1
										? "exercise"
										: "exercises"}{" "}
									· {dayjsLib(draft.createdAt).format("lll")}
								</Text>
								{draft.error ? (
									<Alert color="red" title="Last synchronization error">
										{draft.error}
									</Alert>
								) : null}
								<Group>
									<Button
										size="xs"
										loading={isBusy}
										disabled={isOffline}
										onClick={async () => {
											setBusyDraftId(draft.id);
											try {
												const result = await syncFitnessDraft(draft);
												const href = $path("/fitness/:entity/:id", {
													id: result.entityId,
													entity: result.entity,
												});
												notifications.show({
													color: "green",
													title: `${isTemplate ? "Template" : "Workout"} synchronized`,
													message: (
														<Anchor component={Link} to={href}>
															View it on the server
														</Anchor>
													),
												});
											} catch (error) {
												notifications.show({
													color: "red",
													message:
														error instanceof Error
															? error.message
															: String(error),
												});
											} finally {
												setBusyDraftId(undefined);
											}
										}}
									>
										{draft.status === "failed" ? "Retry" : "Sync"}
									</Button>
									<Button
										size="xs"
										variant="light"
										disabled={Boolean(currentWorkout) || isBusy}
										onClick={async () => {
											const workout = await takeFitnessDraftForEditing(draft);
											setTimer(null);
											setStopwatch(null);
											setCurrentWorkout(workout);
											navigate(
												$path("/fitness/:action", {
													action: workout.currentAction,
												}),
											);
										}}
									>
										Edit
									</Button>
									<Button
										size="xs"
										color="red"
										variant="subtle"
										disabled={
											isBusy ||
											(isOffline &&
												(Object.keys(draft.uploadedAssetKeys).length > 0 ||
													(draft.workout.locallyUploadedAssetKeys || [])
														.length > 0))
										}
										onClick={() =>
											openConfirmationModal(
												"Discard this draft and its locally stored media? This cannot be undone.",
												async () => {
													setBusyDraftId(draft.id);
													try {
														await discardFitnessDraft(draft);
													} catch (error) {
														notifications.show({
															color: "red",
															message:
																error instanceof Error
																	? error.message
																	: String(error),
														});
													} finally {
														setBusyDraftId(undefined);
													}
												},
											)
										}
									>
										Discard
									</Button>
								</Group>
							</Stack>
						</Paper>
					);
				})}
			</Stack>
		</Container>
	);
}
