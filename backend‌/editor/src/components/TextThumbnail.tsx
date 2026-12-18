import type { TextPreset } from "@/text/catalog"

export function TextThumbnail({ entry, light = false }: { entry: TextPreset; light?: boolean }) {
  const fg = light ? "#273b4e" : "#e1efff"
  const muted = light ? "#8c9bab" : "#557089"
  const accent = "#65b8ff"
  const table = ["table", "tableIndex", "report"].includes(entry.kind)
  return <svg viewBox="0 0 96 56" className="size-full" aria-hidden="true">
    {table ? <>
      <rect x="10" y="7" width="76" height="42" fill={entry.kind === "report" ? "#f4f4ef" : "#1b3047"} stroke={muted} />
      {[20, 30, 40].map((y) => <path key={y} d={`M10 ${y}h76`} stroke={muted} strokeWidth="0.7" />)}
      {[28, 47, 66].map((x) => <path key={x} d={`M${x} 7v42`} stroke={muted} strokeWidth="0.7" />)}
    </> : entry.kind === "change" ? <text x="48" y="35" textAnchor="middle" fill={entry.id.endsWith("down") ? "#ff7f87" : entry.id.endsWith("up") ? "#54df9d" : fg} fontSize="18">{entry.id.endsWith("down") ? "↓50%" : entry.id.endsWith("up") ? "↑50%" : "—0%"}</text>
      : entry.kind === "wordCloud" ? <><text x="13" y="24" fill={accent} fontSize="13">India</text><text x="45" y="32" fill="#65d9bf" fontSize="12">China</text><text x="16" y="42" fill="#e4ba5c" fontSize="8">Brazil</text></>
      : entry.kind === "flip" ? <>{[0, 1, 2, 3].map((i) => <g key={i}><rect x={12 + i * 18} y="12" width="16" height="32" rx="2" fill="#243a50" /><text x={20 + i * 18} y="35" textAnchor="middle" fill={fg} fontSize="18">{i + 1}</text></g>)}</>
      : entry.kind === "metric" ? <text x="48" y="37" textAnchor="middle" fill={accent} fontSize="21">12345</text>
      : <><text x="12" y="24" fill={fg} fontSize="11">基础文本</text>{entry.kind === "multiline" && <><path d="M12 31h70M12 37h55" stroke={muted} strokeWidth="2" /></>}</>}
  </svg>
}
