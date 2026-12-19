import {
	Anchor,
	Button,
	Code,
	Container,
	Group,
	List,
	Stack,
	Text,
} from "@mantine/core";
import { isRouteErrorResponse, Link, useRouteError } from "react-router";
import { $path } from "safe-routes";
import { clearOfflineData, useOfflineStatus } from "~/lib/shared/offline";
import { discordLink } from "./utils";

export function ErrorBoundary() {
	const error = useRouteError();
	const { isOffline } = useOfflineStatus();
	const message = isRouteErrorResponse(error)
		? error.data.message
		: error instanceof Error
			? error.message
			: String(error);

	if (isOffline)
		return (
			<Container size="sm" py={{ base: 100, md: 200 }}>
				<Stack p={{ base: "sm", md: "xl" }}>
					<Text fz={{ base: 30, md: 40 }}>Not available offline</Text>
					<Text>
						Reconnect to load this page, or return to an area you previously
						visited.
					</Text>
					<Button variant="outline" onClick={() => window.history.back()}>
						Go back
					</Button>
				</Stack>
			</Container>
		);

	return (
		<Container size="sm" py={{ base: 100, md: 200 }}>
			<Stack p={{ base: "sm", md: "xl" }}>
				<Text c="red" fz={{ base: 30, md: 40 }}>
					We encountered an error
				</Text>
				{message ? (
					<Code mah={100} c="pink">
						{message}
					</Code>
				) : null}
				<Group wrap="nowrap">
					<Button
						fullWidth
						color="green"
						variant="outline"
						onClick={() => window.location.reload()}
					>
						Reload
					</Button>
					<Button
						fullWidth
						color="blue"
						component={Link}
						variant="outline"
						to={$path("/api/logout")}
						onClick={() => void clearOfflineData()}
					>
						Logout
					</Button>
				</Group>
				{isRouteErrorResponse(error) ? null : (
					<>
						<Text>This could be due to several reasons:</Text>
						<List>
							<List.Item>Your login session has expired/revoked.</List.Item>
							<List.Item>
								You don't have permission to perform this action.
							</List.Item>
							<List.Item>There was a backend server error.</List.Item>
						</List>
						<Text>
							In most cases, logging out and then logging back in should fix the
							issue.
						</Text>
						<Text>
							If the error still persists please contact the developer on{" "}
							<Anchor
								target="_blank"
								href={discordLink}
								rel="noreferrer noopener"
							>
								Discord
							</Anchor>{" "}
							or create an issue on{" "}
							<Anchor
								target="_blank"
								rel="noreferrer noopener"
								href="https://github.com/ignisda/ryot/issues"
							>
								Github
							</Anchor>
							.
						</Text>
					</>
				)}
			</Stack>
		</Container>
	);
}
