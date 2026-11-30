import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApiDown } from "../lib/api";
import { devicePhoneClient, deviceProfile } from "../lib/phoneClient";
import { Alerts, SeniorHome } from "./PhonePanels";
import { Phone } from "./Phone";
import { Banner } from "./ui";

/**
 * The real phone app for one person, opened from the personal link the bank gives them:
 *   /#/phone/{senior|trusted}/{id}?t={phone token}
 * No officer sign-in: the signed phone token only gives access to this person's own calls and alerts.
 */
export function DeviceApp({ personType, personId, token }: { personType: "senior" | "trusted"; personId: string; token: string }) {
  const qc = useQueryClient();
  const apiDown = useApiDown();
  const client = useMemo(() => devicePhoneClient(personType, personId, token), [personType, personId, token]);
  const profile = useQuery({
    queryKey: ["device-profile", personType, personId],
    queryFn: () => deviceProfile(personType, personId, token),
    refetchInterval: 5_000,
    retry: 1,
  });

  if (profile.isError) {
    return (
      <main className="mx-auto max-w-md p-6">
        <Banner tone="error" testId="device-link-invalid">
          {(profile.error as Error).message}
        </Banner>
      </main>
    );
  }
  const p = profile.data;
  if (!p) return <p className="p-6 text-center text-slate-500">Connecting to Saavdhan…</p>;

  return (
    <div className="min-h-[100dvh] bg-slate-100 dark:bg-slate-950">
      {apiDown && (
        <div className="p-2">
          <Banner tone="error" testId="api-down">
            Cannot reach Saavdhan. Retrying…
          </Banner>
        </div>
      )}
      <Phone
        device
        testId={personType}
        personType={personType}
        personId={personId}
        client={client}
        sttFake={p.stt === "fake"}
        devMode={false}
        name={p.name}
        subtitle={
          personType === "senior"
            ? `${p.bank.name} · Saavdhan protection`
            : `Trusted person for ${p.customerName ?? ""}${p.status === "PENDING_CONSENT" ? " · pending consent" : ""}`
        }
        language={p.preferredLanguage}
        onLanguageChange={(l) => void client.setLanguage(l).then(() => qc.invalidateQueries({ queryKey: ["device-profile"] }))}
        home={
          personType === "senior" ? (
            <SeniorHome
              enrolmentStatus={p.enrolmentStatus ?? "NOT_ENROLLED"}
              stopSwitchOn={!!p.stopSwitchOn}
              trustedPersonName={p.trustedPersonName ?? null}
              client={client}
              onChanged={() => void profile.refetch()}
            />
          ) : (
            <Alerts client={client} cacheKey={`device-${personId}`} language={p.preferredLanguage} />
          )
        }
      />
    </div>
  );
}
