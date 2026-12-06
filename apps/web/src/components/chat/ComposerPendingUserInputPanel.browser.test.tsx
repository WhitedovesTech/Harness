import { EnvironmentId, RuntimeRequestId, ThreadId } from "@ocean/contracts";
import {
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@ocean/client-runtime/state/pending-user-input";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import type { PendingUserInput } from "../../session-logic";
import { Select, SelectTrigger } from "../ui/select";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-shortcuts"),
  createdAt: "2026-10-31T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

function confirmationPrompt(questionCount: number): PendingUserInput {
  return {
    requestId: RuntimeRequestId.make("question-confirmation"),
    createdAt: "2026-10-31T00:00:00.000Z",
    dismissible: false,
    responseCapability: "live",
    questions: Array.from({ length: questionCount }, (_, index) => ({
      id: `question-${index}`,
      header: `Question ${index + 1}`,
      question: `Choose for question ${index + 1}`,
      options: [
        { label: "Incremental", description: "One module at a time" },
        { label: "Big bang", description: "All at once" },
      ],
      multiSelect: false,
    })),
  };
}

function PendingInputHarness({
  pendingUserInput,
  initialAnswers = {},
  initialQuestionIndex = 0,
  onAdvance,
  onPrevious,
}: {
  pendingUserInput: PendingUserInput;
  initialAnswers?: Record<string, PendingUserInputDraftAnswer>;
  initialQuestionIndex?: number;
  onAdvance: () => void;
  onPrevious: () => void;
}) {
  const [answers, setAnswers] = useState(initialAnswers);
  const [questionIndex, setQuestionIndex] = useState(initialQuestionIndex);
  return (
    <ComposerPendingUserInputPanel
      pendingUserInputs={[pendingUserInput]}
      cwd={undefined}
      threadRef={threadRef}
      respondingRequestIds={[]}
      answers={answers}
      questionIndex={questionIndex}
      onToggleOption={(questionId, optionValue) => {
        const question = pendingUserInput.questions.find((entry) => entry.id === questionId);
        if (!question) return;
        setAnswers((existing) => ({
          ...existing,
          [questionId]: togglePendingUserInputOptionSelection(
            question,
            existing[questionId],
            optionValue,
          ),
        }));
      }}
      onAdvance={onAdvance}
      onPrevious={() => {
        onPrevious();
        setQuestionIndex((index) => Math.max(0, index - 1));
      }}
      onDismiss={vi.fn()}
    />
  );
}

it.each<{ focus: string; control: ReactNode; toggles: boolean }>([
  { focus: "a page button", control: <button type="button" aria-label="Focused" />, toggles: true },
  {
    focus: "a dialog",
    control: (
      <div role="dialog">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a popup",
    control: (
      <div data-slot="menu-popup">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a menu",
    control: (
      <div role="menu">
        <button type="button" role="menuitem" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a select",
    control: (
      <select aria-label="Focused">
        <option>One</option>
      </select>
    ),
    toggles: false,
  },
  {
    focus: "a closed select menu",
    control: (
      <Select>
        <SelectTrigger aria-label="Focused" />
      </Select>
    ),
    toggles: false,
  },
  {
    focus: "a device screen that takes the key",
    control: (
      <div
        role="application"
        aria-label="Focused"
        tabIndex={0}
        onKeyDown={(event) => event.preventDefault()}
      />
    ),
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus toggles an option: $toggles",
  async ({ control, toggles }) => {
    const onToggleOption = vi.fn();
    await using screen = await render(
      <>
        {control}
        <ComposerPendingUserInputPanel
          pendingUserInputs={[prompt]}
          cwd={undefined}
          threadRef={threadRef}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={onToggleOption}
          onAdvance={vi.fn()}
          onPrevious={vi.fn()}
          onDismiss={vi.fn()}
        />
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    screen.getByLabelText("Focused").element().focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
  },
);

it("selects a last-question option without submitting until the user confirms", async () => {
  const onAdvance = vi.fn();
  await using screen = await render(
    <PendingInputHarness
      pendingUserInput={confirmationPrompt(1)}
      onAdvance={onAdvance}
      onPrevious={vi.fn()}
    />,
  );
  using _timers = fakeTimers();
  const option = screen.getByRole("button", { name: /Incremental/ });

  await userEvent.click(option);
  await act(() => vi.advanceTimersByTime(1_000));

  expect(onAdvance).not.toHaveBeenCalled();
  await expect.element(option).toHaveAttribute("aria-pressed", "true");

  await userEvent.click(screen.getByRole("button", { name: /Big bang/ }));
  await expect
    .element(screen.getByRole("button", { name: /Big bang/ }))
    .toHaveAttribute("aria-pressed", "true");
  expect(onAdvance).not.toHaveBeenCalled();
});

it("submits the last question with Enter or the Submit button", async () => {
  const onAdvance = vi.fn();
  await using screen = await render(
    <PendingInputHarness
      pendingUserInput={confirmationPrompt(1)}
      onAdvance={onAdvance}
      onPrevious={vi.fn()}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: /Incremental/ }));
  await act(() =>
    screen
      .getByRole("button", { name: /Big bang/ })
      .element()
      .focus(),
  );
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: /Big bang/ }))
    .toHaveAttribute("aria-pressed", "true");
  expect(onAdvance).not.toHaveBeenCalled();

  await act(() => (document.activeElement as HTMLElement | null)?.blur());
  await userEvent.keyboard("{Enter}");
  expect(onAdvance).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("button", { name: "Submit" }));
  expect(onAdvance).toHaveBeenCalledTimes(2);
});

it("keeps auto-advancing intermediate single-select questions", async () => {
  const onAdvance = vi.fn();
  await using screen = await render(
    <PendingInputHarness
      pendingUserInput={confirmationPrompt(2)}
      onAdvance={onAdvance}
      onPrevious={vi.fn()}
    />,
  );
  using _timers = fakeTimers();

  await userEvent.click(screen.getByRole("button", { name: /Incremental/ }));
  expect(onAdvance).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(200));

  expect(onAdvance).toHaveBeenCalledTimes(1);
});

it("goes back from the confirm state to the previous answer", async () => {
  const onPrevious = vi.fn();
  await using screen = await render(
    <PendingInputHarness
      pendingUserInput={confirmationPrompt(2)}
      initialQuestionIndex={1}
      initialAnswers={{ "question-0": { selectedOptionValues: ["Incremental"] } }}
      onAdvance={vi.fn()}
      onPrevious={onPrevious}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Previous question" }));

  expect(onPrevious).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByText("Question 1")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Incremental/ }))
    .toHaveAttribute("aria-pressed", "true");
});

it("activates the focused Back button with Enter instead of submitting", async () => {
  const onAdvance = vi.fn();
  const onPrevious = vi.fn();
  await using screen = await render(
    <PendingInputHarness
      pendingUserInput={confirmationPrompt(2)}
      initialQuestionIndex={1}
      initialAnswers={{
        "question-0": { selectedOptionValues: ["Incremental"] },
        "question-1": { selectedOptionValues: ["Incremental"] },
      }}
      onAdvance={onAdvance}
      onPrevious={onPrevious}
    />,
  );

  await act(() =>
    screen.container.querySelector<HTMLElement>('button[aria-label="Previous question"]')?.focus(),
  );
  await userEvent.keyboard("{Enter}");

  expect(onAdvance).not.toHaveBeenCalled();
  expect(onPrevious).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByText("Question 1")).toBeVisible();
});
