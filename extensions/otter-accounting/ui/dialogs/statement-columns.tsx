import { Field } from "@otter/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { Switch } from "@otter/ui/components/switch";
import {
  FIELDS,
  FIELD_LABELS,
  type DateFormat,
  type Field as MappedField,
  type Mapping,
} from "../../shared/import/mapping";

const NONE = "__none__";
const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  ymd: "Year, month, day",
  dmy: "Day, month, year",
  mdy: "Month, day, year",
};

export function StatementColumns({
  mapping,
  names,
  setMapping,
}: {
  mapping: Mapping;
  names: string[];
  setMapping: (patch: Partial<Mapping>) => void;
}) {
  return (
    <div className="flex flex-col gap-2.5">
      <span className="text-body text-muted-foreground">Which of the file's columns is which</span>
      <div className="grid grid-cols-3 gap-x-3 gap-y-2.5">
        {FIELDS.map((field) => (
          <ColumnSelect
            key={field}
            field={field}
            names={names}
            value={mapping.columns[field]}
            onChange={(column) => setMapping({ columns: { ...mapping.columns, [field]: column } })}
          />
        ))}
        <Field label="Dates are written">
          <Select
            value={mapping.dateFormat}
            items={Object.entries(DATE_FORMAT_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
            onValueChange={(next) => next && setMapping({ dateFormat: next as DateFormat })}
          >
            <SelectTrigger aria-label="Date format">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(DATE_FORMAT_LABELS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Decimals after a">
          <Select
            value={mapping.decimal}
            items={[
              { value: ",", label: "Comma (12,50)" },
              { value: ".", label: "Point (12.50)" },
            ]}
            onValueChange={(next) => next && setMapping({ decimal: next as "." | "," })}
          >
            <SelectTrigger aria-label="Decimal separator">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value=",">Comma (12,50)</SelectItem>
              <SelectItem value=".">Point (12.50)</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <label className="flex items-center gap-2 text-body text-foreground">
        <Switch
          checked={mapping.invert}
          onCheckedChange={(checked: boolean) => setMapping({ invert: Boolean(checked) })}
        />
        The file writes money out as a positive amount
      </label>
    </div>
  );
}

function ColumnSelect({
  field,
  names,
  value,
  onChange,
}: {
  field: MappedField;
  names: string[];
  value: number | undefined;
  onChange: (column: number | undefined) => void;
}) {
  const items = [
    { value: NONE, label: "Not in the file" },
    ...names.map((name, i) => ({ value: String(i), label: name })),
  ];
  return (
    <Field label={FIELD_LABELS[field]}>
      <Select
        value={value === undefined ? NONE : String(value)}
        items={items}
        onValueChange={(next) =>
          onChange(next === null || next === NONE ? undefined : Number(next))
        }
      >
        <SelectTrigger aria-label={FIELD_LABELS[field]}>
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
    </Field>
  );
}
