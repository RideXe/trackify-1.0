import { useEffect, useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import { Gauge } from '../icons';
import { PhotoField } from '../components/PhotoCapture';
import { Button, Card, Sheet, s as ui } from '../components/ui';
import { useStrings } from '../i18n';
import { endDutyTrip, readingProblem, startDutyTrip } from '../services/odometer';
import type { TrackerConfig } from '../services/storage';
import { quickPosition } from '../services/tracking';

/**
 * Start trip / End trip (module `odometer`): the odometer reading and a camera-only photo. Saved on
 * the phone first, so it works without signal; the reading cannot be lower than the last one.
 */
export function OdometerSheet({
  config,
  visible,
  onClose,
  onDone,
}: {
  config: TrackerConfig;
  visible: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useStrings();
  const trip = config.localDutyTrip;
  const ending = trip !== undefined;
  const [value, setValue] = useState('');
  const [photo, setPhoto] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setValue('');
    setPhoto(undefined);
  }, [visible]);

  const minimum = ending ? trip.startKm : config.lastEndReadingKm;
  const problem = value ? readingProblem(value, minimum) : undefined;
  const reading = Number(value.trim());
  const driven =
    ending && !problem && value ? Math.round((reading - trip.startKm) * 10) / 10 : undefined;

  async function save() {
    if (!photo || readingProblem(value, minimum)) return;
    setBusy(true);
    try {
      const position = await quickPosition(config, 4_000);
      const where =
        position && 'latitude' in position && 'longitude' in position
          ? { latitude: Number(position.latitude), longitude: Number(position.longitude) }
          : undefined;
      if (ending) await endDutyTrip(config, trip, reading, photo, where);
      else await startDutyTrip(config, reading, photo, where);
      onDone();
    } catch (reason) {
      Alert.alert(reason instanceof Error ? reason.message : t('retry'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      closeLabel={t('close')}
      onClose={onClose}
      title={ending ? t('endTrip') : t('startTrip')}
      visible={visible}
    >
      <Card>
        {ending ? (
          <Text style={ui.muted}>
            {t('tripStartedAt')
              .replace(
                '{time}',
                new Date(trip.startTime).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              )
              .replace('{km}', trip.startKm.toLocaleString())}
          </Text>
        ) : (
          config.lastEndReadingKm !== undefined && (
            <Text style={ui.muted}>
              {t('lastTripEnded').replace('{km}', config.lastEndReadingKm.toLocaleString())}
            </Text>
          )
        )}
        <View>
          <Text style={ui.label}>{t('odometerReading')}</Text>
          <TextInput
            keyboardType="numeric"
            maxLength={9}
            onChangeText={(text) => setValue(text.replace(/[^\d.]/g, ''))}
            placeholder="km"
            style={[ui.input, { fontSize: 28, fontWeight: '700' }]}
            value={value}
          />
          {problem && (
            <Text style={{ color: '#B42318', marginTop: 6 }}>
              {problem.key === 'odometerLower'
                ? t('odometerLower').replace('{km}', problem.km.toLocaleString())
                : t('odometerInvalid')}
            </Text>
          )}
          {driven !== undefined && (
            <Text style={[ui.muted, { marginTop: 6 }]}>
              {t('odometerDriven').replace('{km}', driven.toLocaleString())}
            </Text>
          )}
        </View>
        <PhotoField disabled={busy} label={t('odometerPhoto')} uri={photo} onChange={setPhoto} />
        <Text style={ui.muted}>{t('odometerHint')}</Text>
      </Card>
      <Button
        busy={busy}
        disabled={!value || !!problem || !photo}
        icon={Gauge}
        kind={ending ? 'danger' : 'success'}
        onPress={() => void save()}
        title={ending ? t('endTrip') : t('startTrip')}
      />
    </Sheet>
  );
}
