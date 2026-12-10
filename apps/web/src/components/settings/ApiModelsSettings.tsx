import { useState } from "react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ApiModelSetting } from "@ocean/provider-api/settings";
import { T, useGT } from "gt-react";
import { PencilIcon, PlusIcon, XIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";

const decodeModels = Schema.decodeUnknownOption(Schema.Array(ApiModelSetting));
const decodeModel = Schema.decodeUnknownOption(ApiModelSetting);

export function ApiModelsSettings({
  value,
  onChange,
  managedReason,
}: {
  readonly value: unknown;
  readonly onChange: (next: Record<string, unknown>) => void | Promise<boolean>;
  readonly managedReason: string | undefined;
}) {
  const gt = useGT();
  const config =
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const models = Option.getOrElse(decodeModels(config.models), () => []);
  const [editing, setEditing] = useState<{ originalSlug?: string; draft: ApiModelSetting } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);

  const saveModels = async (next: ReadonlyArray<ApiModelSetting>) => {
    setSaving(true);
    const saved = await onChange({ ...config, models: next });
    setSaving(false);
    return saved !== false;
  };

  return (
    <SettingsRow
      title={gt("Configured models")}
      description={gt("The first model in this list is the default.")}
      managed={managedReason}
      control={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={editing !== null || saving}
          onClick={() => setEditing({ draft: { slug: "" } })}
        >
          <PlusIcon />
          <T>Add model</T>
        </Button>
      }
    >
      <div className="divide-y divide-border/60">
        {models.map((model, index) => (
          <div key={model.slug} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-medium">{model.name ?? model.slug}</span>
                {index === 0 ? (
                  <Badge variant="outline" size="sm">
                    <T>Default</T>
                  </Badge>
                ) : null}
              </div>
              {model.name ? (
                <p className="truncate font-mono text-2xs text-muted-foreground">{model.slug}</p>
              ) : null}
            </div>
            {managedReason === undefined ? (
              <div className="flex items-center gap-1">
                {index > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={editing !== null || saving}
                    aria-label={gt("Set {model} as default", { model: model.slug })}
                    onClick={() =>
                      void saveModels([
                        model,
                        ...models.filter((entry) => entry.slug !== model.slug),
                      ])
                    }
                  >
                    <T>Set as default</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={editing !== null || saving}
                  aria-label={gt("Edit model {model}", { model: model.slug })}
                  onClick={() => setEditing({ originalSlug: model.slug, draft: model })}
                >
                  <PencilIcon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-destructive"
                  disabled={editing !== null || saving}
                  aria-label={gt("Remove model {model}", { model: model.slug })}
                  onClick={() =>
                    void saveModels(models.filter((entry) => entry.slug !== model.slug))
                  }
                >
                  <XIcon />
                </Button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {editing !== null && managedReason === undefined ? (
        <ApiModelEditor
          initial={editing.draft}
          existingSlugs={
            new Set(
              models
                .filter((model) => model.slug !== editing.originalSlug)
                .map((model) => model.slug),
            )
          }
          saving={saving}
          onCancel={() => setEditing(null)}
          onSave={async (model) => {
            const next =
              editing.originalSlug === undefined
                ? [...models, model]
                : models.map((entry) => (entry.slug === editing.originalSlug ? model : entry));
            if (await saveModels(next)) setEditing(null);
          }}
        />
      ) : null}
    </SettingsRow>
  );
}

function ApiModelEditor({
  initial,
  existingSlugs,
  saving,
  onCancel,
  onSave,
}: {
  readonly initial: ApiModelSetting;
  readonly existingSlugs: ReadonlySet<string>;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onSave: (model: ApiModelSetting) => Promise<void>;
}) {
  const gt = useGT();
  const [slug, setSlug] = useState(initial.slug);
  const [name, setName] = useState(initial.name ?? "");
  const [contextWindow, setContextWindow] = useState(initial.contextWindow?.toString() ?? "");
  const [maxOutputTokens, setMaxOutputTokens] = useState(initial.maxOutputTokens?.toString() ?? "");
  const [submitted, setSubmitted] = useState(false);
  const model = decodeModel({
    slug,
    ...(name.trim() ? { name } : {}),
    ...(contextWindow ? { contextWindow: Number(contextWindow) } : {}),
    ...(maxOutputTokens ? { maxOutputTokens: Number(maxOutputTokens) } : {}),
  });
  const duplicate = existingSlugs.has(slug.trim());
  const inputs = [
    { label: gt("Model slug"), value: slug, set: setSlug },
    { label: gt("Model name (optional)"), value: name, set: setName },
    {
      label: gt("Context window (tokens)"),
      value: contextWindow,
      set: setContextWindow,
      numeric: true,
    },
    {
      label: gt("Maximum output tokens"),
      value: maxOutputTokens,
      set: setMaxOutputTokens,
      numeric: true,
    },
  ];

  return (
    <fieldset disabled={saving} className="grid gap-3 border-t border-border/60 py-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {inputs.map((input) => (
          <label key={input.label} className="grid gap-1 text-xs">
            {input.label}
            <Input
              size="sm"
              value={input.value}
              inputMode={input.numeric ? "numeric" : undefined}
              onChange={(event) => input.set(event.currentTarget.value)}
              spellCheck={false}
            />
          </label>
        ))}
      </div>
      {submitted && (duplicate || Option.isNone(model)) ? (
        <p role="alert" className="text-xs text-destructive">
          {duplicate
            ? gt("A model with this slug already exists.")
            : gt("Enter a model slug and use positive whole numbers for any token limits.")}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setSubmitted(true);
            if (!duplicate && Option.isSome(model)) void onSave(model.value);
          }}
        >
          <T>Save model</T>
        </Button>
      </div>
    </fieldset>
  );
}
