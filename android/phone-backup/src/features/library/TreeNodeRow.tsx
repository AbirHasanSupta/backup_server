import React from 'react';
import { ActivityIndicator, Pressable, Text, TouchableOpacity, View } from 'react-native';
import { AppColors, Spacing } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';

export type TreeNodeFileLike = {
  path: string;
  size: number;
  modified_time: number;
  uploaded_time?: number;
  missing_on_disk?: boolean;
};

export type TreeNodeLike<TFile extends TreeNodeFileLike = TreeNodeFileLike> = {
  name: string;
  key: string;
  isFolder: boolean;
  file?: TFile;
  children: TreeNodeLike<TFile>[];
  totalSize: number;
  fileCount: number;
  filePaths: string[];
  loaded?: boolean;
  loading?: boolean;
};

export type TreeNodeRowProps<TFile extends TreeNodeFileLike = TreeNodeFileLike> = {
  node: TreeNodeLike<TFile>;
  depth: number;
  isExpanded: boolean;
  selectedPaths: Set<string>;
  selectionMode: boolean;
  isLoadingSelection: boolean;
  folderSelectionState: (node: any, selectedPaths: Set<string>) => 'none' | 'partial' | 'all';
  getCategoryMeta: (name: string) => { icon: string; iosIcon: string; label: string };
  formatSize: (bytes: number) => string;
  formatDate: (ts: number | undefined) => string;
  onToggleNode: (node: any) => void;
  onEnterSelectionMode: (node: any) => void;
  onToggleExpand: (key: string) => void;
  onPreview: (file: TFile) => void;
  onWarmPreview: (file: TFile) => void;
  styles: Record<string, any>;
  colors: AppColors;
};

export const TreeNodeRow = React.memo(function TreeNodeRow<TFile extends TreeNodeFileLike>({
  node,
  depth,
  isExpanded,
  selectedPaths,
  selectionMode,
  isLoadingSelection,
  folderSelectionState,
  getCategoryMeta,
  formatSize,
  formatDate,
  onToggleNode,
  onEnterSelectionMode,
  onToggleExpand,
  onPreview,
  onWarmPreview,
  styles,
  colors,
}: TreeNodeRowProps<TFile>) {
  const indent = depth * 16;

  if (!node.isFolder && node.loading && node.name === '__loading__') {
    return (
      <View
        style={{
          paddingLeft: indent + Spacing.four,
          paddingVertical: Spacing.three,
          flexDirection: 'row',
          alignItems: 'center',
          gap: Spacing.two,
        }}
      >
        <ActivityIndicator size="small" color={colors.primary} />
      </View>
    );
  }

  if (!node.isFolder) {
    const isSelected = selectedPaths.has(node.key);
    const isMissingOnDisk = Boolean(node.file?.missing_on_disk);
    const catMeta = getCategoryMeta(node.name);

    const handlePress = () => {
      if (selectionMode) {
        onToggleNode(node);
      } else if (node.file) {
        onPreview(node.file);
      }
    };

    const handleLongPress = () => {
      if (selectionMode) onToggleNode(node);
      else onEnterSelectionMode(node);
    };

    return (
      <Pressable
        style={[
          styles.fileRow,
          { paddingLeft: indent + Spacing.four },
          isSelected && styles.fileRowSelected,
        ]}
        onPress={handlePress}
        onPressIn={() => {
          if (node.file) onWarmPreview(node.file);
        }}
        onLongPress={handleLongPress}
        delayLongPress={400}
        android_ripple={{ color: colors.primarySoft }}
        accessibilityRole="button"
        accessibilityState={selectionMode ? { selected: isSelected } : undefined}
        accessibilityLabel={node.name}
      >
        {selectionMode ? (
          <TouchableOpacity
            onPress={handleLongPress}
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
            activeOpacity={0.7}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: isSelected }}
            accessibilityLabel={`Select ${node.name}`}
          >
            <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
              {isSelected ? (
                <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={13} />
              ) : null}
            </View>
          </TouchableOpacity>
        ) : (
          <View style={[styles.fileIconWrap, isMissingOnDisk && styles.fileIconWrapMissing]}>
            <AppIcon
              androidName={isMissingOnDisk ? 'cloud_off' : catMeta.icon}
              iosName={isMissingOnDisk ? 'icloud.slash' : catMeta.iosIcon}
              color={isMissingOnDisk ? colors.warning : colors.primary}
              size={18}
            />
          </View>
        )}

        <View style={styles.fileInfo}>
          <Text style={styles.fileName} numberOfLines={1}>
            {node.name}
          </Text>
          <View style={styles.fileMetaRow}>
            <Text style={styles.fileSize}>{formatSize(node.file!.size)}</Text>
            <Text style={styles.fileDot}>·</Text>
            <Text style={styles.fileDate}>
              {formatDate(node.file!.uploaded_time ?? node.file!.modified_time)}
            </Text>
            {isMissingOnDisk && (
              <>
                <Text style={styles.fileDot}>·</Text>
                <View style={styles.missingRowBadge}>
                  <Text style={styles.missingRowBadgeText}>Not on disk</Text>
                </View>
              </>
            )}
          </View>
        </View>

        <AppIcon
          androidName={
            selectionMode ? (isSelected ? 'check_circle' : 'radio_button_unchecked') : 'chevron_right'
          }
          iosName={
            selectionMode ? (isSelected ? 'checkmark.circle.fill' : 'circle') : 'chevron.right'
          }
          color={selectionMode ? (isSelected ? colors.primary : colors.textMuted) : colors.textMuted}
          size={selectionMode ? 20 : 14}
        />
      </Pressable>
    );
  }

  const selState = folderSelectionState(node, selectedPaths);
  const isPartial = selState === 'partial';
  const isAllSelected = selState === 'all';
  const checkboxStyle = [
    styles.checkbox,
    (isAllSelected || isPartial) && styles.checkboxSelected,
    isPartial && styles.checkboxPartial,
  ];

  return (
    <View style={[styles.folderRow, { paddingLeft: indent + Spacing.four }]}>
      <TouchableOpacity
        style={styles.chevronBtn}
        onPress={() => onToggleExpand(node.key)}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 4 }}
        accessibilityRole="button"
        accessibilityLabel={`${isExpanded ? 'Collapse' : 'Expand'} folder ${node.name}`}
      >
        <AppIcon
          androidName={isExpanded ? 'expand_more' : 'chevron_right'}
          iosName={isExpanded ? 'chevron.down' : 'chevron.right'}
          color={colors.textSecondary}
          size={22}
        />
      </TouchableOpacity>
      <TouchableOpacity
        style={checkboxStyle}
        onPress={() => {
          if (selectionMode) onToggleNode(node);
          else onEnterSelectionMode(node);
        }}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isAllSelected }}
        accessibilityLabel={`Select folder ${node.name}`}
      >
        {isLoadingSelection ? (
          <ActivityIndicator size="small" color={isAllSelected ? colors.white : colors.primary} />
        ) : (
          <>
            {isAllSelected && <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={13} />}
            {isPartial && <View style={styles.partialDot} />}
          </>
        )}
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.folderLabelBtn}
        onPress={() => onToggleExpand(node.key)}
        onLongPress={() => {
          if (selectionMode) onToggleNode(node);
          else onEnterSelectionMode(node);
        }}
        delayLongPress={400}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={`Open folder ${node.name}`}
      >
        <AppIcon androidName="folder" iosName="folder.fill" color={colors.primary} size={18} />
        <Text style={styles.folderName} numberOfLines={1}>
          {node.name}
        </Text>
      </TouchableOpacity>
      {node.fileCount > 0 ? (
        <View style={styles.folderBadge}>
          <Text style={styles.folderBadgeText}>
            {node.fileCount} {node.fileCount === 1 ? 'file' : 'files'}
          </Text>
          <Text style={styles.folderBadgeSize}>{formatSize(node.totalSize)}</Text>
        </View>
      ) : node.loaded && node.children.length === 0 ? (
        <View style={styles.folderBadge}>
          <Text style={styles.folderBadgeText}>Empty</Text>
        </View>
      ) : null}
    </View>
  );
}) as <TFile extends TreeNodeFileLike>(props: TreeNodeRowProps<TFile>) => React.ReactElement;
