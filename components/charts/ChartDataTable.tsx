/**
 * IV-19: text alternative for charts. Renders the chart's data as a
 * visually-hidden table so screen-reader users get the same values
 * sighted users read from the bars/slices/line (not color-only, not
 * hover-tooltip-only). Pair with aria-hidden="true" on the chart itself.
 */
export default function ChartDataTable({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: [string, string];
  rows: [string, string][];
}) {
  if (!rows.length) return <p className="sr-only">{caption}: no data.</p>;
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{columns[0]}</th>
          <th scope="col">{columns[1]}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, value], i) => (
          <tr key={`${label}-${i}`}>
            <th scope="row">{label}</th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
