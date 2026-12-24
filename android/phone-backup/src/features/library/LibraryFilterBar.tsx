import React, { useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet } from '@/components/ui';
import { hapticSelection } from '@/utils/haptics';

export type SortField = 'name' | 'date' | 'type' | 'size';
export type SortDir = 'asc' | 'desc';

export const LIBRARY_SORT_OPTIONS: {
  field: SortField;
  label: string;
  androidIcon: string;
  iosIcon: string;
}[] = [
  { field: 'date', label: 'Date', androidIcon: 'schedule', iosIcon: 'clock' },
  { field: 'name', label: 'Name', androidIcon: 'sort_by_alpha', iosIcon: 'textformat' },
  { field: 'type', label: 'Type', androidIcon: 'category', iosIcon: 'square.grid.2x2' },
  { field: 'size', label: 'Size', androidIcon: 'data_usage', iosIcon: 'internaldrive' },
];

export type LibraryFilterBarProps = {
  query: string;
  onQueryChange: (value: string) => void;
  matchCount: number;
  totalCount: number;
  isFeed?: boolean;
  sortField: SortField;
  sortDir: SortDir;
  onSortChange: (field: SortField, dir: SortDir) => void;
  showMissingFilter?: boolean;
  missingOnly?: boolean;
  onToggleMissingOnly?: () => void;
  missingDisabled?: boolean;
  colors: AppColors;
};

export function LibraryFilterBar({
  query,
  onQueryChange,
  matchCount,
  totalCount,
  isFeed = false,
  sortField,
  sortDir,
  onSortChange,
  showMissingFilter = false,
  missingOnly = false,
  onToggleMissingOnly,
  missingDisabled = false,
  colors,
}: LibraryFilterBarProps) {
  const [showSortSheet, setShowSortSheet] = useState(false);
  const isFiltering = query.trim().length > 0;

  const handleSortSelect = (field: SortField) => {
    hapticSelection();
    onSortChange(field, field === sortField && sortDir === 'asc' ? 'desc' : 'asc');
    setShowSortSheet(false);
  };

  return (
    <View style={[styles.wrap, isFeed && styles.wrapFeed]}>
      <View style={styles.searchAndSortRow}>
        <View
          style={[
            styles.searchBox,
            { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
          ]}
        >
          <AppIcon androidName="search" iosName="magnifyingglass" color={colors.textMuted} size={16} />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            value={query}
            onChangeText={onQueryChange}
            placeholder={isFeed ? 'Search device, file, folder, caption…' : 'Search files by name'}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            underlineColorAndroid="transparent"
            accessibilityLabel={isFeed ? 'Search feed' : 'Search files by name'}
          />
          {query.length > 0 && (
            <TouchableOpacity
              onPress={() => onQueryChange('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
            >
              <AppIcon
                androidName="close"
                iosName="xmark.circle.fill"
                color={colors.textMuted}
                size={16}
              />
            </TouchableOpacity>
          )}
        </View>

        {showMissingFilter && onToggleMissingOnly && (
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              onToggleMissingOnly();
            }}
            disabled={missingDisabled}
            activeOpacity={0.75}
            style={[
              styles.iconToggleBtn,
              missingOnly
                ? { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder }
                : { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
              missingDisabled && { opacity: 0.45 },
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: missingOnly }}
            accessibilityLabel="Filter files not on server disk"
            accessibilityHint="Show only files recorded in DB that are missing from server disk"
          >
            <AppIcon
              androidName="cloud_off"
              iosName="icloud.slash"
              color={missingOnly ? colors.warning : colors.textSecondary}
              size={18}
            />
            {missingOnly && (
              <View style={[styles.activeDot, { backgroundColor: colors.warning }]} />
            )}
          </TouchableOpacity>
        )}

        <TouchableOpacity
          onPress={() => setShowSortSheet(true)}
          style={[
            styles.sortButton,
            {
              backgroundColor: showSortSheet ? colors.primarySoft : colors.surface,
              borderColor: showSortSheet ? colors.primary : colors.surfaceBorder,
            },
          ]}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel="Sort options"
          accessibilityHint={`Currently sorted by ${sortField}, ${sortDir === 'asc' ? 'ascending' : 'descending'}`}
        >
          <AppIcon
            androidName="sort"
            iosName="arrow.up.arrow.down"
            color={showSortSheet ? colors.primary : colors.textSecondary}
            size={18}
            fallback="↕"
          />
        </TouchableOpacity>
      </View>

      <AppBottomSheet
        visible={showSortSheet}
        onClose={() => setShowSortSheet(false)}
        title={isFeed ? 'Sort Feed' : 'Sort Files'}
        subtitle="Tap active option to reverse order"
        maxHeightRatio={0.5}
      >
        <View style={styles.sortSheetList}>
          {LIBRARY_SORT_OPTIONS.map((option) => {
            const isActive = option.field === sortField;
            return (
              <TouchableOpacity
                key={option.field}
                style={[
                  styles.sortMenuItem,
                  {
                    borderColor: isActive ? colors.primary : colors.surfaceBorder,
                    backgroundColor: isActive ? colors.primarySoft : colors.surfaceSoft,
                  },
                ]}
                onPress={() => handleSortSelect(option.field)}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                accessibilityLabel={
                  isActive
                    ? `${option.label}, ${sortDir === 'asc' ? 'ascending' : 'descending'}. Tap to reverse.`
                    : `Sort by ${option.label}`
                }
              >
                <AppIcon
                  androidName={option.androidIcon}
                  iosName={option.iosIcon}
                  color={isActive ? colors.primary : colors.textSecondary}
                  size={18}
                />
                <Text
                  style={[
                    styles.sortMenuItemText,
                    { color: isActive ? colors.primary : colors.text },
                  ]}
                >
                  {option.label}
                </Text>
                {isActive && (
                  <View style={styles.sortDirection}>
                    <AppIcon
                      androidName={sortDir === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                      iosName={sortDir === 'asc' ? 'arrow.up' : 'arrow.down'}
                      color={colors.primary}
                      size={16}
                    />
                    <Text style={[styles.sortDirectionText, { color: colors.primary }]}>
                      {sortDir === 'asc' ? 'Asc' : 'Desc'}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      </AppBottomSheet>

      {showMissingFilter && onToggleMissingOnly && missingOnly && (
        <View style={styles.activeChipRow}>
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              onToggleMissingOnly();
            }}
            style={[
              styles.activeFilterChip,
              { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
            ]}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel="Remove Missing on disk filter"
          >
            <AppIcon androidName="cloud_off" iosName="icloud.slash" color={colors.warning} size={13} />
            <Text style={[styles.activeFilterChipText, { color: colors.warning }]}>
              Missing on disk
            </Text>
            <AppIcon androidName="close" iosName="xmark" color={colors.warning} size={13} />
          </TouchableOpacity>
        </View>
      )}

      {isFiltering && (
        <Text style={[styles.matchLabel, { color: colors.textMuted }]}>
          {matchCount.toLocaleString()} of {totalCount.toLocaleString()} {isFeed ? 'posts' : 'files'}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.one + 2,
    gap: Spacing.one + 2,
  },
  wrapFeed: {
    paddingTop: Spacing.one + 2,
    paddingBottom: Spacing.one + 2,
    gap: Spacing.one,
  },
  searchAndSortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    height: 40,
  },
  searchInput: {
    flex: 1,
    fontSize: TextScale.sm,
    fontWeight: '600',
    paddingVertical: 8,
  },
  iconToggleBtn: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  activeDot: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  sortButton: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sortSheetList: {
    gap: Spacing.two,
    paddingBottom: Spacing.three,
  },
  sortMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderWidth: 1,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.three,
  },
  sortMenuItemText: { flex: 1, fontSize: TextScale.sm, fontWeight: '700' },
  sortDirection: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  sortDirectionText: { fontSize: TextScale.xs, fontWeight: '800' },
  activeChipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  activeFilterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  activeFilterChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  matchLabel: { fontSize: TextScale.xs, fontWeight: '600' },
});
