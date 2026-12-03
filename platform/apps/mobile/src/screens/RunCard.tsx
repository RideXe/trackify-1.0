import { useState } from 'react';
import { Alert, Share, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { Bus, Play, QrCode, Square } from '../icons';
import { Button, Card, Sheet, s as ui } from '../components/ui';
import { useStrings } from '../i18n';
import { phoneRequest, RejectedError } from '../services/phone-api';
import type { TrackerConfig } from '../services/storage';

/**
 * The college bus card (module `collegeTransport`): the run now or next, Start run / End run,
 * and the bus's student QR code to show or share. The phone stays in the bus, so there is no
 * scanning. Without signal the run still starts by itself when the bus leaves its first stop.
 */
export function RunCard({ config, onChanged }: { config: TrackerConfig; onChanged: () => void }) {
  const { t } = useStrings();
  const [busy, setBusy] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const run = config.college?.run;
  const link = config.college?.busLink;
  const time = (ms: number) =>
    new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  async function act(action: 'start' | 'end') {
    if (!run) return;
    setBusy(true);
    try {
      await phoneRequest(config, `/phone/runs/${encodeURIComponent(run.runId)}/${action}`, {
        method: 'POST',
      });
      onChanged();
    } catch (error) {
      if (error instanceof RejectedError) Alert.alert(error.message);
      else Alert.alert(action === 'start' ? t('runNoSignalStart') : t('runNoSignalEnd'));
    } finally {
      setBusy(false);
    }
  }

  if (!run && !link) return null;
  return (
    <Card>
      <View style={[ui.row, { gap: 8 }]}>
        <Bus size={20} />
        <Text style={{ fontWeight: '700', fontSize: 16 }}>
          {run ? t('yourRunNow') : t('noRunNow')}
        </Text>
      </View>
      {run && (
        <>
          <Text style={{ fontSize: 20, fontWeight: '800' }}>{run.routeName}</Text>
          <Text style={ui.muted}>
            {t('runSummary')
              .replace('{first}', run.stops[0] ? time(run.stops[0].plannedAt) : '—')
              .replace('{stops}', String(run.stops.length))
              .replace('{end}', time(run.scheduledEnd))}
          </Text>
          {run.stops[0] && (
            <Text style={ui.muted}>
              {t('runStartAt')}{' '}
              {run.stops
                .slice(0, 3)
                .map((stop) => stop.name)
                .join(', ')}
              {run.stops.length > 3 ? '…' : ''}
            </Text>
          )}
          {run.status === 'scheduled' && (
            <Button
              busy={busy}
              icon={Play}
              kind="success"
              onPress={() => void act('start')}
              title={t('startRun')}
            />
          )}
          {run.status === 'live' && (
            <Button
              busy={busy}
              icon={Square}
              kind="danger"
              onPress={() => void act('end')}
              title={t('endRun')}
            />
          )}
        </>
      )}
      {link && (
        <Button
          icon={QrCode}
          kind="secondary"
          onPress={() => setQrOpen(true)}
          title={t('shareBusQr')}
        />
      )}
      <Sheet
        closeLabel={t('close')}
        onClose={() => setQrOpen(false)}
        title={t('shareBusQr')}
        visible={qrOpen}
      >
        <Card>
          <View style={{ alignItems: 'center', paddingVertical: 12 }}>
            {link && <QRCode size={240} value={link} />}
          </View>
          <Text style={ui.muted}>{t('busQrHint')}</Text>
        </Card>
        <Button
          kind="primary"
          onPress={() => link && void Share.share({ message: `${t('busQrShareText')} ${link}` })}
          title={t('share')}
        />
      </Sheet>
    </Card>
  );
}
