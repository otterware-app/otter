import { useNavigate } from "@tanstack/react-router";
import { Button } from "@otter/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";

export function ConnectTodoist({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <div className="flex items-center justify-between gap-3">
      <p>Connect your Todoist account to get started.</p>
      <Button
        size="sm"
        onClick={() => {
          onClose();
          void navigate({
            to: "/settings/$pane/$item",
            params: { pane: "accounts", item: "todoist" },
          });
        }}
      >
        Open settings
      </Button>
    </div>
  );
}

export function Choice({
  label,
  value,
  onChange,
  empty,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  empty?: string;
  options: { id: string; name: string }[];
}) {
  const items = [
    ...(empty ? [{ value: "__empty__", label: empty }] : []),
    ...options.map((o) => ({ value: o.id, label: o.name })),
  ];
  return (
    <Select
      value={value || "__empty__"}
      items={items}
      onValueChange={(v) => {
        if (v !== null) onChange(v === "__empty__" ? "" : v);
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
