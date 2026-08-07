import { describe, expect, it } from "bun:test";
import { screen as blessedScreen } from "neo-neo-bblessed";
import type { Core } from "../core/backlog.ts";
import type { Task } from "../types/index.ts";
import { renderBoardTui } from "../ui/board.ts";
import { createFilterHeader, formatFilterHeaderLabel } from "../ui/components/filter-header.ts";
import { viewTaskEnhanced } from "../ui/task-viewer-with-search.ts";
import { createScreen, formatTuiTitle, preserveTerminalTitle } from "../ui/tui.ts";
import { withTimeout } from "./test-utils.ts";

type TestScreen = ReturnType<typeof createScreen> & {
	program: ReturnType<typeof createScreen>["program"] & { cols: number; rows: number };
	realloc(): void;
	screenshot(): string;
};

function configureTestScreen(screen: ReturnType<typeof createScreen>): TestScreen {
	const testScreen = screen as unknown as TestScreen;
	testScreen.program.cols = 100;
	testScreen.program.rows = 30;
	testScreen.realloc();
	return testScreen;
}

describe("formatTuiTitle", () => {
	it("puts the configured project first so terminal tabs remain distinguishable", () => {
		expect(formatTuiTitle("Apollo", "Board", "Backlog Board")).toBe("Apollo - Board");
		expect(formatTuiTitle("Zephyr", "Tasks", "Backlog Tasks")).toBe("Zephyr - Tasks");
	});

	it("uses the generic title for missing and placeholder project names", () => {
		for (const projectName of [undefined, "", "   ", "Untitled Project", " untitled project "]) {
			expect(formatTuiTitle(projectName, "Board", "Backlog Board")).toBe("Backlog Board");
		}
	});

	it("removes terminal control characters from configured project names", () => {
		expect(formatTuiTitle("\u0007Apollo\u001b", "Board", "Backlog Board")).toBe("Apollo - Board");
		expect(formatTuiTitle("\u001bUntitled Project\u009d", "Board", "Backlog Board")).toBe("Backlog Board");
	});
});

describe("preserveTerminalTitle", () => {
	it("pushes the prior title and pops it exactly once on cleanup", () => {
		const writes: string[] = [];
		const events: string[] = [];
		const restore = preserveTerminalTitle({
			write: (text) => {
				writes.push(text);
				events.push("write");
				return true;
			},
			flush: () => events.push("flush"),
		});

		expect(writes).toEqual(["\u001b[22;0t"]);
		restore();
		expect(writes).toEqual(["\u001b[22;0t", "\u001b[23;0t"]);
		expect(events).toEqual(["write", "flush", "write"]);
		restore();
		expect(writes).toHaveLength(2);
	});
});

describe("createScreen", () => {
	it("restores the prior terminal title after a titled screen is destroyed", () => {
		const originalWrite = process.stdout.write;
		const chunks: string[] = [];
		process.stdout.write = ((chunk: string | Uint8Array) => {
			chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
			return true;
		}) as typeof process.stdout.write;

		try {
			const screen = createScreen({ smartCSR: false, title: "Apollo - Board" });
			screen.destroy();
		} finally {
			process.stdout.write = originalWrite;
		}

		const output = chunks.join("");
		const pushIndex = output.indexOf("\u001b[22;0t");
		const titleIndex = output.indexOf("\u001b]0;Apollo - Board\u0007");
		const popIndex = output.indexOf("\u001b[23;0t");
		expect(pushIndex).toBeGreaterThanOrEqual(0);
		expect(titleIndex).toBeGreaterThan(pushIndex);
		expect(popIndex).toBeGreaterThan(titleIndex);
	});
});

describe("project-aware board chrome", () => {
	it("shows the project in the tab and Filters border, then restores the title on Ctrl-C", async () => {
		const task: Task = {
			id: "TASK-1",
			title: "First",
			status: "To Do",
			assignee: [],
			createdDate: "2026-08-07 00:00",
			labels: [],
			dependencies: [],
		};
		const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
		const originalWrite = process.stdout.write;
		const chunks: string[] = [];
		Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
		process.stdout.write = ((chunk: string | Uint8Array) => {
			chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
			return true;
		}) as typeof process.stdout.write;

		let screen: TestScreen | undefined;
		try {
			screen = configureTestScreen(createScreen({ smartCSR: false }));
			const board = renderBoardTui([task], ["To Do", "Done"], "horizontal", 20, {
				projectName: "Apollo",
				screen,
			});
			await new Promise<void>((resolve) => setImmediate(resolve));

			expect(screen.title).toBe("Apollo - Board");
			expect(screen.screenshot()).toContain("Filters · Apollo");
			(screen as unknown as { emit(event: string): void }).emit("key C-c");
			await withTimeout(board, "board Ctrl-C cleanup", 1000);
		} finally {
			if (screen && !(screen as unknown as { destroyed?: boolean }).destroyed) screen.destroy();
			process.stdout.write = originalWrite;
			if (ttyDescriptor) Object.defineProperty(process.stdout, "isTTY", ttyDescriptor);
			else Reflect.deleteProperty(process.stdout, "isTTY");
		}

		const output = chunks.join("");
		const titleIndex = output.indexOf("\u001b]0;Apollo - Board\u0007");
		const restoreIndex = output.lastIndexOf("\u001b[23;0t");
		expect(titleIndex).toBeGreaterThanOrEqual(0);
		expect(restoreIndex).toBeGreaterThan(titleIndex);
	});
});

describe("project-aware task viewer chrome", () => {
	it("keeps the project first in the task title and shows it in the Filters border", async () => {
		const task: Task = {
			id: "TASK-1",
			title: "First",
			status: "To Do",
			assignee: [],
			createdDate: "2026-08-07 00:00",
			labels: [],
			dependencies: [],
		};
		const core = {
			filesystem: {
				listMilestones: async () => [],
				listArchivedMilestones: async () => [],
				loadConfig: async () => ({
					projectName: "Apollo",
					statuses: ["To Do", "Done"],
					labels: [],
				}),
			},
			getTaskWithSubtasks: async () => task,
		} as unknown as Core;
		const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
		const originalWrite = process.stdout.write;
		const chunks: string[] = [];
		Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
		process.stdout.write = ((chunk: string | Uint8Array) => {
			chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
			return true;
		}) as typeof process.stdout.write;

		let activeScreen: TestScreen | undefined;
		try {
			const viewer = viewTaskEnhanced(task, { core, tasks: [task] });
			for (let attempt = 0; attempt < 100; attempt += 1) {
				const currentScreen = (blessedScreen as unknown as { global?: ReturnType<typeof createScreen> }).global;
				if (currentScreen) {
					activeScreen = configureTestScreen(currentScreen);
					break;
				}
				await Bun.sleep(10);
			}
			if (!activeScreen) throw new Error("Task viewer screen was not created");
			activeScreen.render();

			expect(activeScreen.title).toBe("Apollo - Task TASK-1 - First");
			expect(activeScreen.screenshot()).toContain("Filters · Apollo");
			activeScreen.destroy();
			await withTimeout(viewer, "task viewer cleanup", 1000);
		} finally {
			if (activeScreen && !(activeScreen as unknown as { destroyed?: boolean }).destroyed) activeScreen.destroy();
			process.stdout.write = originalWrite;
			if (ttyDescriptor) Object.defineProperty(process.stdout, "isTTY", ttyDescriptor);
			else Reflect.deleteProperty(process.stdout, "isTTY");
		}

		const output = chunks.join("");
		const titleIndex = output.indexOf("\u001b]0;Apollo - Task TASK-1 - First\u0007");
		const restoreIndex = output.lastIndexOf("\u001b[23;0t");
		expect(titleIndex).toBeGreaterThanOrEqual(0);
		expect(restoreIndex).toBeGreaterThan(titleIndex);
	});
});

describe("formatFilterHeaderLabel", () => {
	it("shows the project inside the existing Filters border without adding a row", () => {
		expect(formatFilterHeaderLabel("Apollo")).toBe("\u00A0Filters · Apollo\u00A0");
		expect(formatFilterHeaderLabel("Untitled Project")).toBe("\u00A0Filters\u00A0");
	});

	it("renders the project in the existing border without changing the header height", () => {
		const screen = configureTestScreen(createScreen({ smartCSR: false }));
		const createHeader = (projectName?: string) =>
			createFilterHeader({
				parent: screen,
				projectName,
				statuses: ["To Do", "Done"],
				availableLabels: [],
				availableMilestones: [],
				onFilterChange: () => {},
				onFilterPickerOpen: () => {},
			});

		try {
			const namedHeader = createHeader("Apollo");
			const namedHeight = namedHeader.getHeight();
			screen.render();
			expect(screen.screenshot()).toContain("Filters · Apollo");
			namedHeader.destroy();

			const genericHeader = createHeader();
			expect(genericHeader.getHeight()).toBe(namedHeight);
			genericHeader.destroy();
		} finally {
			screen.destroy();
		}
	});
});
