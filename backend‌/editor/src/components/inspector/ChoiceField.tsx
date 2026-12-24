import { Field, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

export function ChoiceField({ label, current, options, change }: {
  label: string; current: string; options: [string, string][]; change: (id: string) => void
}) {
  return (
    <Field className="min-w-0 gap-1.5">
      <FieldLabel className="text-xs">{label}</FieldLabel>
      <Select value={current} onValueChange={change}>
        <SelectTrigger aria-label={label} size="sm" className="w-full text-xs"><SelectValue placeholder="请选择" /></SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            {options.map(([id, name]) => <SelectItem value={id} key={id}>{name}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}
