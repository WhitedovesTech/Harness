import "~/index.css";

import { EnvironmentId, ProjectId, type NotebookRevisionSummary } from "@ocean/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

vi.mock("~/speech/useTextFieldSpeech", () => ({
  useTextFieldSpeech: (input: { text: string; onTextChange: (text: string) => void }) => ({
    ...input,
    freezesEditor: false,
    insertDictation: () => input.onTextChange(`${input.text} dictated`),
  }),
  TextFieldSpeechControls: ({ speech }: { speech: { insertDictation: () => void } }) => (
    <button type="button" onClick={speech.insertDictation}>
      Start voice input
    </button>
  ),
}));

import { ProjectNotebookPanelView, type NotebookSaveOutcome } from "./ProjectNotebookPanel";

const REVISIONS: NotebookRevisionSummary[] = [
  { revision: 2, updatedAt: "2026-01-02T00:00:00.000Z", size: 5 },
  { revision: 1, updatedAt: "2026-01-01T00:00:00.000Z", size: 3 },
];

function Harness(props: {
  onSave: (content: string, expectedRevision: number) => Promise<NotebookSaveOutcome>;
  onReload?: () => Promise<{ content: string; revision: number } | null>;
  onOpenRevisions?: () => void;
}) {
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  return (
    <ProjectNotebookPanelView
      environmentId={EnvironmentId.make("environment-local")}
      projectId={ProjectId.make("project-1")}
      initial={{ content: "hello", revision: 1 }}
      initialLoading={false}
      canSave
      revisionsOpen={revisionsOpen}
      onRevisionsOpenChange={(open) => {
        setRevisionsOpen(open);
        if (open) props.onOpenRevisions?.();
      }}
      revisions={revisionsOpen ? REVISIONS : null}
      onSave={props.onSave}
      onRestoreRevision={async () => ({ status: "error" })}
      onFetchRevision={async (revision) => ({
        revision,
        content: `revision ${revision} body`,
        updatedAt: "2026-01-01T00:00:00.000Z",
      })}
      onReload={props.onReload ?? (async () => ({ content: "reloaded", revision: 3 }))}
    />
  );
}

describe("ProjectNotebookPanel", () => {
  it("autosaves typed text with the expected revision and loads revisions only when opened", async () => {
    const onSave = vi.fn(
      async (content: string, expectedRevision: number): Promise<NotebookSaveOutcome> => ({
        status: "saved",
        revision: expectedRevision + 1,
        content,
      }),
    );
    const onOpenRevisions = vi.fn();
    await using _screen = await render(
      <Harness onSave={onSave} onOpenRevisions={onOpenRevisions} />,
    );

    const editor = page.getByLabelText("Project notebook");
    await expect.element(editor).toHaveValue("hello");
    expect(onOpenRevisions).not.toHaveBeenCalled();
    expect(page.getByText("Revision 2").query()).toBeNull();

    await userEvent.fill(editor, "hello notebook");
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("hello notebook", 1), {
      timeout: 4000,
    });
    await expect.element(page.getByText("Saved")).toBeVisible();

    await page.getByRole("button", { name: "Start voice input" }).click();
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("hello notebook dictated", 2), {
      timeout: 4000,
    });

    await page.getByRole("button", { name: "Revisions" }).click();
    expect(onOpenRevisions).toHaveBeenCalledTimes(1);
    await expect.element(page.getByText(/Revision 2/)).toBeVisible();
    await expect.element(page.getByText(/Revision 1/)).toBeVisible();
  });

  it("shows a conflict reload that replaces the draft with the latest saved text", async () => {
    const onSave = vi.fn(async (): Promise<NotebookSaveOutcome> => ({ status: "conflict" }));
    const onReload = vi.fn(async () => ({ content: "from elsewhere", revision: 5 }));
    await using _screen = await render(<Harness onSave={onSave} onReload={onReload} />);

    await userEvent.fill(page.getByLabelText("Project notebook"), "mine");
    await act(async () => {
      await vi.waitFor(() => expect(onSave).toHaveBeenCalled(), { timeout: 4000 });
    });
    await page.getByRole("button", { name: "Conflict, reload" }).click();
    expect(onReload).toHaveBeenCalledTimes(1);
    await expect.element(page.getByLabelText("Project notebook")).toHaveValue("from elsewhere");
    await expect.element(page.getByText("Saved")).toBeVisible();
  });
});
