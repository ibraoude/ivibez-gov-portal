"use client";

// Settings -> Notifications (Part C PWA): per-device push opt-in.
// The same card is embedded at the top of /notifications.
import { PageHeader } from "@/app/components/backoffice/shared";
import PushNotificationsCard from "@/app/components/pwa/PushNotificationsCard";

export default function NotificationSettingsPage() {
  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Notification Settings"
        sub="Push notifications for this device. In-app notifications and email are unaffected."
      />
      <div className="max-w-3xl">
        <PushNotificationsCard />
        <p className="text-sm text-slate-500">
          Tip: on iPhone/iPad, open ivibezsolutions.com in Safari, tap
          Share → Add to Home Screen, then open iVIbeZ from the Home
          Screen and enable notifications here. Each device opts in
          separately; turning push off here only affects this device.
        </p>
      </div>
    </div>
  );
}
