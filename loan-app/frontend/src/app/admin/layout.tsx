import React, { Suspense } from "react";
import { UIProvider } from "../../context/UIContext";
import { NotificationProvider } from "../../context/NotificationContext";
import { LocationAlertProvider } from "../../context/LocationAlertContext";
import { PhoneAlertProvider } from "../../context/PhoneAlertContext";
import NavTracker from "../../components/NavTracker";
import DeviceLocationPinger from "../../components/DeviceLocationPinger";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <UIProvider>
      <NotificationProvider>
        <LocationAlertProvider>
          <PhoneAlertProvider>
          <Suspense fallback={null}>
            <NavTracker />
          </Suspense>
          <DeviceLocationPinger />
          <div className="flex-1 animate-fade-in w-full max-w-[800px] mx-auto sm:max-w-none sm:px-0">
            {children}
          </div>
          </PhoneAlertProvider>
        </LocationAlertProvider>
      </NotificationProvider>
    </UIProvider>
  );
}
