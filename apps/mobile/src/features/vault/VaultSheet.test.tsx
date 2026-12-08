import { EnvironmentId, ProjectId, type VaultEntry } from "@ocean/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import * as Dialog from "../../components/ui/Dialog";

const mocks = vi.hoisted(() => {
  const commands = { list: vi.fn(), set: vi.fn(), rename: vi.fn(), delete: vi.fn() };
  return {
    commands,
    canChange: true,
    Slot: ({ children }: { children?: ReactNode }) => children,
  };
});

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  ScrollView: mocks.Slot,
  View: mocks.Slot,
  Keyboard: { dismiss: () => {} },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: () => {} }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: { readonly value: unknown }, select?: (value: unknown) => unknown) =>
    select ? select(atom.value) : atom.value,
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    listVault: { name: "list" },
    setVaultSecret: { name: "set", permissionAtom: () => ({ value: mocks.canChange }) },
    renameVaultSecret: { name: "rename" },
    deleteVaultSecret: { name: "delete" },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly name: string }) =>
    mocks.commands[command.name as keyof typeof mocks.commands],
}));
vi.mock("../../state/entities", () => ({ useProject: () => ({ title: "Ocean" }) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: mocks.Slot,
  AppTextInput: ({
    accessibilityLabel,
    placeholder,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    placeholder: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/SecretTextInput", () => ({
  SecretTextInput: ({
    accessibilityLabel,
    placeholder,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    placeholder: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm: vi.fn(), alert: vi.fn() }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: mocks.Slot }));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));

import { VaultSheet } from "./VaultSheet";

const environmentId = EnvironmentId.make("env");
const projectId = ProjectId.make("project");
const kaggle = {
  name: "kaggle",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
} as VaultEntry;

function listReturns(entries: ReadonlyArray<VaultEntry>) {
  mocks.commands.list.mockResolvedValue({ _tag: "Success", value: { entries } });
}

async function mount(): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(<VaultSheet route={{ params: { environmentId, projectId } }} />);
  });
  return { container, root };
}

function buttonNamed(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`No button "${label}"`);
  return button;
}

async function typeInto(input: HTMLInputElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.canChange = true;
  mocks.commands.set.mockReset();
  mocks.commands.delete.mockReset();
  vi.mocked(Dialog.confirm).mockClear();
}

it("lists secret names and dates, with no input fields until one is being added", async () => {
  setup();
  listReturns([kaggle]);
  const { container, root } = await mount();
  try {
    expect(container.textContent).toContain("kaggle");
    expect(container.textContent).toContain("Updated");
    expect(container.querySelectorAll("input")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("saves a new secret by name and value, then forgets the value", async () => {
  setup();
  listReturns([]);
  mocks.commands.set.mockResolvedValue({ _tag: "Success", value: {} });
  const { container, root } = await mount();
  try {
    expect(container.textContent).toContain(
      "Agents can use these by name; they never see the value in chat.",
    );
    await act(async () => buttonNamed(container, "Add secret").click());
    const name = container.querySelector<HTMLInputElement>('input[aria-label="Secret name"]')!;
    const value = container.querySelector<HTMLInputElement>('input[aria-label="Secret value"]')!;
    await typeInto(name, "kaggle_token");
    await typeInto(value, "s3cret-value");
    await act(async () => buttonNamed(container, "Save secret").click());

    expect(mocks.commands.set).toHaveBeenCalledWith({
      environmentId,
      input: { projectId, name: "kaggle_token", value: "s3cret-value" },
    });
    expect(container.textContent).not.toContain("s3cret-value");
    expect(container.querySelectorAll("input")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("asks for confirmation before deleting a secret", async () => {
  setup();
  listReturns([kaggle]);
  mocks.commands.delete.mockResolvedValue({ _tag: "Success", value: {} });
  const { container, root } = await mount();
  try {
    await act(async () => buttonNamed(container, "Delete").click());

    expect(Dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete "kaggle" from the project .env?',
        destructive: true,
      }),
    );
    expect(mocks.commands.delete).not.toHaveBeenCalled();

    const request = vi.mocked(Dialog.confirm).mock.calls[0]![0];
    await act(async () => request.onConfirm());
    expect(mocks.commands.delete).toHaveBeenCalledWith({
      environmentId,
      input: { projectId, name: "kaggle" },
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
