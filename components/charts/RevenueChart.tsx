"use client";

import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import ChartDataTable from "./ChartDataTable";

export default function RevenueChart({ data }: { data: any[] }) {

  return (

    <div className="bg-white rounded-xl border shadow p-6">

      <h2 className="text-lg font-semibold mb-4">
        Monthly Revenue
      </h2>

      <div aria-hidden="true">
      <ResponsiveContainer width="100%" height={300}>

        <LineChart data={data}>

          <CartesianGrid strokeDasharray="3 3" />

          <XAxis dataKey="month" />

          <YAxis />

          <Tooltip formatter={(value:any)=>`$${value.toLocaleString()}`} />

          <Line
            type="monotone"
            dataKey="revenue"
            stroke="#047857"
            strokeWidth={3}
          />

        </LineChart>

      </ResponsiveContainer>
      </div>
      <ChartDataTable caption="Monthly revenue data" columns={["Month", "Revenue"]}
        rows={data.map((d: any) => [String(d.month ?? ""), `$${Number(d.revenue ?? 0).toLocaleString()}`])} />

    </div>

  );
}