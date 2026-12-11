import {
  type EnvironmentId,
  type UsageBudget,
  type UsageBudgetMetric,
  type UsageBudgetPeriod,
} from "@ocean/contracts";
import { usageBudgetTargetId } from "@ocean/shared/usageBudgets";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function UsageBudgetDialog({
  environmentId,
  driver,
  model,
  targetLabel,
  budget,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: string;
  readonly model?: string | undefined;
  readonly targetLabel: string;
  readonly budget: UsageBudget | undefined;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [period, setPeriod] = useState<UsageBudgetPeriod>(budget?.period ?? "monthly");
  const [metric, setMetric] = useState<UsageBudgetMetric>(budget?.metric ?? "tokens");
  const [limit, setLimit] = useState(budget?.limit.toString() ?? "1000000");
  const [label, setLabel] = useState(budget?.label ?? "");
  const [enabled, setEnabled] = useState(budget?.enabled ?? true);
  const numericLimit = Number(limit);
  const targetId = usageBudgetTargetId(driver, model);
  const close = () => onOpenChange(false);
  const save = () => {
    if (!Number.isFinite(numericLimit) || numericLimit <= 0) return;
    updateSettings({
      usageBudgets: {
        [targetId]: {
          period,
          metric,
          limit: numericLimit,
          ...(label.trim() ? { label: label.trim() } : {}),
          enabled,
        },
      },
    });
    close();
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{budget ? <T>Edit local quota</T> : <T>Set local quota</T>}</DialogTitle>
          <DialogDescription>
            <T>
              Measure <Var>{targetLabel}</Var> from Ocean’s local token and API-cost history. This
              is a budget meter, not a provider-enforced limit.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>
                  <T>Period</T>
                </Label>
                <Select
                  value={period}
                  onValueChange={(value) => setPeriod(value as UsageBudgetPeriod)}
                >
                  <SelectTrigger aria-label={gt("Quota period")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="5h">
                      <T>5 hours</T>
                    </SelectItem>
                    <SelectItem value="daily">
                      <T>Daily</T>
                    </SelectItem>
                    <SelectItem value="weekly">
                      <T>Weekly</T>
                    </SelectItem>
                    <SelectItem value="monthly">
                      <T>Monthly</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>
                  <T>Metric</T>
                </Label>
                <Select
                  value={metric}
                  onValueChange={(value) => setMetric(value as UsageBudgetMetric)}
                >
                  <SelectTrigger aria-label={gt("Quota metric")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="tokens">
                      <T>Tokens</T>
                    </SelectItem>
                    <SelectItem value="costUsd">
                      <T>API cost (USD)</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usage-budget-limit">
                <T>Limit</T>
              </Label>
              <Input
                id="usage-budget-limit"
                type="number"
                min="0"
                step="any"
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
                autoFocus
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usage-budget-label">
                <T>Label (optional)</T>
              </Label>
              <Input
                id="usage-budget-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <div className="flex items-center gap-2">
              <Label>
                <Checkbox
                  checked={enabled}
                  onCheckedChange={(checked) => setEnabled(checked === true)}
                />
                <T>Enable this meter</T>
              </Label>
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          {budget ? (
            <Button
              variant="destructive"
              onClick={() => {
                updateSettings({ usageBudgets: { [targetId]: null } });
                close();
              }}
            >
              <T>Clear quota</T>
            </Button>
          ) : null}
          <Button variant="outline" onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!Number.isFinite(numericLimit) || numericLimit <= 0}
          >
            {budget ? gt("Save quota") : gt("Set quota")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
