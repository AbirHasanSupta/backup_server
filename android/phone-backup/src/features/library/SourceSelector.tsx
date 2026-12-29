import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, useToast } from '@/components/ui';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticSelection } from '@/utils/haptics';
import { getGoogleDriveApiKey, saveGoogleDriveApiKey } from '../../../downloader';

export type SourceMode = 'phone' | 'shared';

export type SharedSource = {
  id: string;
  label: string;
  type?: string;
  local?: boolean;
  drive_folder_id?: string;
};

export type SourceSelectorProps = {
  mode: SourceMode;
  sharedSources: SharedSource[];
  selectedSourceId: string | null;
  isLoadingSources: boolean;
  isOffline: boolean;
  onModeChange: (mode: SourceMode) => void;
  onSourceSelect: (source: SharedSource) => void;
  onAddDriveFolder: (link: string, apiKey: string) => Promise<void>;
  onRemoveDriveFolder: (source: SharedSource) => void;
  colors: AppColors;
  showModeSwitch?: boolean;
};

function isDriveSource(src: SharedSource): boolean {
  return Boolean(src.local || src.drive_folder_id || src.type === 'google_drive' || src.type === 'drive');
}

export function SourceSelector({
  mode,
  sharedSources,
  selectedSourceId,
  isLoadingSources,
  isOffline,
  onModeChange,
  onSourceSelect,
  onAddDriveFolder,
  onRemoveDriveFolder,
  colors,
  showModeSwitch = true,
}: SourceSelectorProps) {
  const [showSourceSheet, setShowSourceSheet] = useState(false);
  const [showDriveSheet, setShowDriveSheet] = useState(false);
  const [driveLink, setDriveLink] = useState('');
  const [driveApiKey, setDriveApiKey] = useState('');
  const [showDriveKey, setShowDriveKey] = useState(false);
  const [driveBusy, setDriveBusy] = useState(false);
  const { showToast } = useToast();
  const driveApiKeyRef = useRef(driveApiKey);
  const selectedSource = sharedSources.find((s) => s.id === selectedSourceId);

  const openDriveSheet = () => {
    setShowSourceSheet(false);
    setShowDriveSheet(true);
  };

  const closeDriveSheet = () => {
    void saveGoogleDriveApiKey(driveApiKey).catch(() => {});
    setShowDriveSheet(false);
  };

  useEffect(() => {
    driveApiKeyRef.current = driveApiKey;
  }, [driveApiKey]);

  useEffect(() => {
    if (!showDriveSheet) return;
    let active = true;
    const valueWhenRequested = driveApiKeyRef.current;
    getGoogleDriveApiKey()
      .then((key) => {
        if (active && key && driveApiKeyRef.current === valueWhenRequested) {
          driveApiKeyRef.current = key;
          setDriveApiKey(key);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [showDriveSheet]);

  if (!showModeSwitch) return null;

  return (
    <View style={styles.container}>
      <View
        style={[
          styles.segmentedTrack,
          { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
        ]}
      >
        <TouchableOpacity
          onPress={() => {
            if (mode !== 'phone') hapticSelection();
            setShowSourceSheet(false);
            onModeChange('phone');
          }}
          style={[
            styles.segment,
            mode === 'phone' && {
              backgroundColor: colors.primarySoft,
              borderColor: colors.primary,
            },
          ]}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityState={{ selected: mode === 'phone' }}
          accessibilityLabel="Phone Backups"
        >
          <AppIcon
            androidName="smartphone"
            iosName="iphone"
            color={mode === 'phone' ? colors.primary : colors.textSecondary}
            size={14}
          />
          <Text
            style={[
              styles.segmentText,
              { color: mode === 'phone' ? colors.primary : colors.textSecondary },
            ]}
            numberOfLines={1}
          >
            Phone Backups
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            if (mode !== 'shared') hapticSelection();
            onModeChange('shared');
          }}
          style={[
            styles.segment,
            mode === 'shared' && {
              backgroundColor: colors.primarySoft,
              borderColor: colors.primary,
            },
          ]}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityState={{ selected: mode === 'shared' }}
          accessibilityLabel="Shared Folders"
        >
          <AppIcon
            androidName="folder_open"
            iosName="folder"
            color={mode === 'shared' ? colors.primary : colors.textSecondary}
            size={14}
          />
          <Text
            style={[
              styles.segmentText,
              { color: mode === 'shared' ? colors.primary : colors.textSecondary },
            ]}
            numberOfLines={1}
          >
            Shared Folders
          </Text>
        </TouchableOpacity>
      </View>

      {mode === 'shared' && (
        <View style={styles.sourceRow}>
          {isLoadingSources ? (
            <View style={styles.sharedControlsRow}>
              <View
                style={[
                  styles.sourcePicker,
                  styles.sourceLoadingBox,
                  { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
                ]}
              >
                <ActivityIndicator size="small" color={colors.primary} />
                <Text
                  style={[styles.sourceLoadingText, { color: colors.textSecondary }]}
                  numberOfLines={1}
                >
                  Loading shared folders…
                </Text>
              </View>
              <TouchableOpacity
                style={[
                  styles.addDriveIconBtn,
                  { borderColor: colors.primary, backgroundColor: colors.primarySoft },
                ]}
                onPress={openDriveSheet}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Add Google Drive folder"
              >
                <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={18} />
              </TouchableOpacity>
            </View>
          ) : sharedSources.length === 0 ? (
            <View style={styles.emptySharedWrap}>
              <TouchableOpacity
                style={[
                  styles.addDriveFullBtn,
                  { borderColor: colors.primary, backgroundColor: colors.primarySoft },
                ]}
                onPress={openDriveSheet}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Add Google Drive folder"
              >
                <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={17} />
                <Text style={[styles.addDriveText, { color: colors.primary }]}>
                  Add Google Drive folder
                </Text>
              </TouchableOpacity>
              <Text style={[styles.noSourceText, { color: colors.textMuted }]}>
                {isOffline
                  ? 'Offline — connect to a server or add a public Drive folder.'
                  : 'No server shared folders yet. Add one in Settings or link a Drive folder.'}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.sharedControlsRow}>
                <TouchableOpacity
                  style={[
                    styles.sourcePicker,
                    {
                      backgroundColor: colors.surface,
                      borderColor: showSourceSheet ? colors.primary : colors.surfaceBorder,
                    },
                  ]}
                  onPress={() => setShowSourceSheet(true)}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={
                    selectedSource ? `Shared folder: ${selectedSource.label}` : 'Select a shared folder'
                  }
                >
                  <AppIcon
                    androidName={selectedSource && isDriveSource(selectedSource) ? 'cloud' : 'folder'}
                    iosName={selectedSource && isDriveSource(selectedSource) ? 'cloud.fill' : 'folder.fill'}
                    color={colors.primary}
                    size={16}
                  />
                  <Text style={[styles.sourcePickerText, { color: colors.text }]} numberOfLines={1}>
                    {selectedSource ? selectedSource.label : 'Select a folder…'}
                  </Text>
                  <AppIcon
                    androidName="expand_more"
                    iosName="chevron.down"
                    color={colors.textSecondary}
                    size={18}
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.addDriveIconBtn,
                    { borderColor: colors.primary, backgroundColor: colors.primarySoft },
                  ]}
                  onPress={openDriveSheet}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Add Google Drive folder"
                >
                  <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={18} />
                </TouchableOpacity>
              </View>

              {isOffline && (
                <Text style={[styles.offlineSourceHint, { color: colors.textMuted }]} numberOfLines={1}>
                  Offline · showing Google Drive folders saved on this phone
                </Text>
              )}

              <AppBottomSheet
                visible={showSourceSheet}
                onClose={() => setShowSourceSheet(false)}
                title="Shared Folders"
                subtitle={`${sharedSources.length} ${sharedSources.length === 1 ? 'folder' : 'folders'}`}
                maxHeightRatio={0.68}
              >
                <ScrollView
                  contentContainerStyle={styles.sheetListContent}
                  showsVerticalScrollIndicator={false}
                >
                  {sharedSources.map((src) => {
                    const active = src.id === selectedSourceId;
                    const drive = isDriveSource(src);
                    return (
                      <View
                        key={src.id}
                        style={[
                          styles.sourceMenuItem,
                          {
                            borderColor: active ? colors.primary : colors.surfaceBorder,
                            backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                          },
                        ]}
                      >
                        <TouchableOpacity
                          style={styles.sourceMenuSelect}
                          onPress={() => {
                            hapticSelection();
                            onSourceSelect(src);
                            setShowSourceSheet(false);
                          }}
                          activeOpacity={0.75}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          accessibilityLabel={src.label}
                        >
                          <View
                            style={[
                              styles.sourceIconBadge,
                              { backgroundColor: active ? colors.surface : colors.surfaceElevated },
                            ]}
                          >
                            <AppIcon
                              androidName={drive ? 'cloud' : 'folder'}
                              iosName={drive ? 'cloud.fill' : 'folder.fill'}
                              color={active ? colors.primary : colors.textSecondary}
                              size={16}
                            />
                          </View>
                          <Text
                            style={[
                              styles.sourceMenuItemText,
                              { color: active ? colors.primary : colors.text },
                            ]}
                            numberOfLines={1}
                          >
                            {src.label}
                          </Text>
                          {drive && (
                            <View
                              style={[
                                styles.sourceTypeBadge,
                                { borderColor: active ? colors.primary : colors.surfaceBorder },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.sourceTypeBadgeText,
                                  { color: active ? colors.primary : colors.textMuted },
                                ]}
                              >
                                Drive
                              </Text>
                            </View>
                          )}
                          {active && (
                            <AppIcon androidName="check" iosName="checkmark" color={colors.primary} size={16} />
                          )}
                        </TouchableOpacity>
                        {src.local && (
                          <TouchableOpacity
                            onPress={() => onRemoveDriveFolder(src)}
                            style={styles.sourceRemove}
                            accessibilityRole="button"
                            accessibilityLabel={`Remove ${src.label} from this phone`}
                          >
                            <AppIcon
                              androidName="delete_outline"
                              iosName="trash"
                              color={colors.error}
                              size={16}
                            />
                          </TouchableOpacity>
                        )}
                      </View>
                    );
                  })}

                  <TouchableOpacity
                    style={[
                      styles.sheetAddDriveBtn,
                      { borderColor: colors.primary, backgroundColor: colors.surface },
                    ]}
                    onPress={openDriveSheet}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel="Add Google Drive folder"
                  >
                    <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={17} />
                    <Text style={[styles.addDriveText, { color: colors.primary }]}>
                      Link another Google Drive folder
                    </Text>
                  </TouchableOpacity>
                </ScrollView>
              </AppBottomSheet>
            </>
          )}

          <AppBottomSheet
            visible={showDriveSheet}
            onClose={closeDriveSheet}
            title="Add Google Drive Folder"
            subtitle="Link any folder shared as 'Anyone with the link'"
            maxHeightRatio={0.8}
            disableDismiss={driveBusy}
          >
            <ScrollView
              contentContainerStyle={styles.driveSheetContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={[styles.driveModalHint, { color: colors.textSecondary }]}>
                Google also requires an API key for apps to list the folder contents.
              </Text>
              <TextInput
                value={driveLink}
                onChangeText={setDriveLink}
                placeholder="Paste Google Drive folder link"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Google Drive folder link"
                style={[
                  styles.driveInput,
                  {
                    color: colors.text,
                    borderColor: colors.surfaceBorder,
                    backgroundColor: colors.surfaceSoft,
                  },
                ]}
              />
              <View
                style={[
                  styles.driveInputRow,
                  { borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft },
                ]}
              >
                <TextInput
                  value={driveApiKey}
                  onChangeText={(value) => {
                    driveApiKeyRef.current = value;
                    setDriveApiKey(value);
                  }}
                  onEndEditing={() => {
                    void saveGoogleDriveApiKey(driveApiKey).catch(() => {});
                  }}
                  placeholder="Google Drive API key (for offline/P2P)"
                  placeholderTextColor={colors.textMuted}
                  secureTextEntry={!showDriveKey}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="Google Drive API key"
                  style={[styles.driveInputFlex, { color: colors.text }]}
                />
                <TouchableOpacity
                  onPress={() => setShowDriveKey((v) => !v)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={showDriveKey ? 'Hide API key' : 'Show API key'}
                >
                  <AppIcon
                    androidName={showDriveKey ? 'visibility_off' : 'visibility'}
                    iosName={showDriveKey ? 'eye.slash' : 'eye'}
                    color={colors.textSecondary}
                    size={18}
                  />
                </TouchableOpacity>
              </View>
              <Text style={[styles.driveModalHint, { color: colors.textMuted }]}>
                Optional when the connected server already has a key. Add one here for offline and P2P use; it is saved in the app.
              </Text>
              <TouchableOpacity
                onPress={() =>
                  Linking.openURL('https://console.cloud.google.com/apis/credentials').catch(() => {})
                }
                accessibilityRole="link"
                accessibilityLabel="Open Google Cloud Console to get an API key"
              >
                <Text style={[styles.driveHelpLink, { color: colors.primary }]}>
                  Need an API key? Open Google Cloud Console
                </Text>
              </TouchableOpacity>
              <View style={styles.driveModalActions}>
                <TouchableOpacity
                  onPress={closeDriveSheet}
                  style={[styles.driveCancelBtn, { borderColor: colors.surfaceBorder }]}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel"
                >
                  <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={driveBusy || !driveLink.trim()}
                  style={[
                    styles.driveSubmitBtn,
                    {
                      backgroundColor: colors.primary,
                      opacity: driveBusy || !driveLink.trim() ? 0.55 : 1,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: driveBusy || !driveLink.trim() }}
                  accessibilityLabel="Add Google Drive folder"
                  onPress={async () => {
                    setDriveBusy(true);
                    try {
                      await onAddDriveFolder(driveLink.trim(), driveApiKey.trim());
                      setDriveLink('');
                      setShowDriveSheet(false);
                      showToast({ type: 'success', message: 'Google Drive folder added' });
                    } catch (err: any) {
                      showToast({
                        type: 'error',
                        message: sanitizeErrorMessage(err, 'Could not access this Google Drive folder.'),
                      });
                    } finally {
                      setDriveBusy(false);
                    }
                  }}
                >
                  {driveBusy ? (
                    <ActivityIndicator color={colors.white} />
                  ) : (
                    <Text style={{ color: colors.white, fontWeight: '700' }}>Add folder</Text>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </AppBottomSheet>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingTop: Spacing.two,
  },
  segmentedTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: Spacing.four,
    padding: 3,
    gap: 3,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  segment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: Spacing.two,
    paddingVertical: 7,
    borderRadius: Radius.sm + 1,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  segmentText: { fontSize: TextScale.xs, fontWeight: '700' },
  sourceRow: { paddingHorizontal: Spacing.four, paddingTop: Spacing.two },
  emptySharedWrap: { gap: Spacing.one + 2 },
  addDriveFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    height: 40,
  },
  addDriveIconBtn: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addDriveText: { fontSize: TextScale.xs, fontWeight: '700' },
  sourceLoadingBox: { justifyContent: 'flex-start' },
  sourceLoadingText: { fontSize: TextScale.xs, fontWeight: '600', flex: 1 },
  noSourceText: { fontSize: TextScale.xs, lineHeight: 16 },
  offlineSourceHint: { fontSize: TextScale.xs, fontWeight: '500', marginTop: Spacing.one },
  sharedControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  sourcePicker: {
    flex: 1,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
  },
  sourcePickerText: { flex: 1, fontSize: TextScale.sm, fontWeight: '600' },
  sheetListContent: {
    gap: Spacing.two,
    paddingBottom: Spacing.three,
  },
  sourceMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  sourceMenuSelect: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 4,
  },
  sourceIconBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sourceTypeBadge: {
    borderWidth: 1,
    borderRadius: Radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  sourceTypeBadgeText: { fontSize: 10, fontWeight: '700' },
  sourceRemove: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
  },
  sourceMenuItemText: { flex: 1, fontSize: TextScale.sm, fontWeight: '700' },
  sheetAddDriveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: Radius.lg,
    paddingVertical: Spacing.three,
    marginTop: Spacing.one,
  },
  driveSheetContent: {
    gap: Spacing.three,
    paddingBottom: Spacing.four,
  },
  driveModalHint: { fontSize: 13, lineHeight: 18 },
  driveHelpLink: { fontSize: 12, fontWeight: '700', textDecorationLine: 'underline' },
  driveInput: {
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
  },
  driveInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    gap: 8,
  },
  driveInputFlex: { flex: 1, paddingVertical: 11, fontSize: 14 },
  driveModalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  driveCancelBtn: {
    borderWidth: 1,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.four,
    paddingVertical: 10,
    alignItems: 'center',
  },
  driveSubmitBtn: {
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.five,
    paddingVertical: 10,
    minWidth: 104,
    alignItems: 'center',
  },
});
