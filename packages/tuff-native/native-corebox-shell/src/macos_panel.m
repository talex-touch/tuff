#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    size_t start;
    size_t end;
} TuffPanelHighlightC;

typedef struct {
    const char *id;
    const char *title;
    const char *subtitle;
    const char *badge;
    const TuffPanelHighlightC *highlights;
    size_t highlight_count;
} TuffPanelItemC;

typedef struct {
    void *user_data;
    void (*on_query_change)(void *user_data, const char *query_utf8);
    void (*on_execute)(void *user_data, const char *item_id_utf8);
    void (*on_escape)(void *user_data);
    void (*on_visibility_change)(void *user_data, int visible);
} TuffPanelCallbacksC;

static const CGFloat kPanelWidth = 680.0;
static const CGFloat kSearchBarHeight = 56.0;
static const CGFloat kStatusBarHeight = 26.0;
static const CGFloat kRowHeight = 48.0;
static const NSInteger kMaxVisibleRows = 8;

@interface TuffHighlightRange : NSObject
@property (nonatomic, assign) NSUInteger location;
@property (nonatomic, assign) NSUInteger length;
@end

@implementation TuffHighlightRange
@end

@interface TuffPanelRowModel : NSObject
@property (nonatomic, copy) NSString *itemId;
@property (nonatomic, copy) NSString *title;
@property (nonatomic, copy) NSString *subtitle;
@property (nonatomic, copy) NSString *badge;
@property (nonatomic, copy) NSArray<TuffHighlightRange *> *highlights;
@end

@implementation TuffPanelRowModel
@end

@interface TuffFloatingPanel : NSPanel
@end

@implementation TuffFloatingPanel

- (BOOL)canBecomeKeyWindow {
    return YES;
}

- (BOOL)canBecomeMainWindow {
    return NO;
}

@end

@interface TuffPanelController : NSObject <NSTextFieldDelegate, NSTableViewDataSource, NSTableViewDelegate, NSWindowDelegate>
@property (nonatomic, assign) TuffPanelCallbacksC callbacks;
@property (nonatomic, strong) TuffFloatingPanel *panel;
@property (nonatomic, strong) NSVisualEffectView *vibrancyView;
@property (nonatomic, strong) NSTextField *searchField;
@property (nonatomic, strong) NSBox *separatorLine;
@property (nonatomic, strong) NSScrollView *scrollView;
@property (nonatomic, strong) NSTableView *tableView;
@property (nonatomic, strong) NSTextField *statusLabel;
@property (nonatomic, strong) NSTextField *hintLabel;
@property (nonatomic, strong) NSArray<TuffPanelRowModel *> *items;

- (instancetype)initWithCallbacks:(TuffPanelCallbacksC)callbacks showInitially:(BOOL)showInitially;
- (void)applyItems:(NSArray<TuffPanelRowModel *> *)items status:(NSString *)status;
- (void)applyStatus:(NSString *)status;
- (void)setPanelVisible:(BOOL)visible;
@end

@implementation TuffPanelController

- (instancetype)initWithCallbacks:(TuffPanelCallbacksC)callbacks showInitially:(BOOL)showInitially {
    self = [super init];
    if (!self) {
        return nil;
    }

    _callbacks = callbacks;
    _items = @[];

    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];

    NSWindowStyleMask style = NSWindowStyleMaskNonactivatingPanel
        | NSWindowStyleMaskBorderless
        | NSWindowStyleMaskFullSizeContentView;
    NSRect initialRect = NSMakeRect(0.0, 0.0, kPanelWidth, kSearchBarHeight + kStatusBarHeight);

    _panel = [[TuffFloatingPanel alloc] initWithContentRect:initialRect
                                                  styleMask:style
                                                    backing:NSBackingStoreBuffered
                                                      defer:NO];
    _panel.delegate = self;
    _panel.level = NSFloatingWindowLevel;
    _panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
        | NSWindowCollectionBehaviorFullScreenAuxiliary
        | NSWindowCollectionBehaviorTransient;
    _panel.opaque = NO;
    _panel.backgroundColor = [NSColor clearColor];
    _panel.hasShadow = YES;
    _panel.hidesOnDeactivate = NO;
    _panel.movableByWindowBackground = YES;
    _panel.releasedWhenClosed = NO;

    _vibrancyView = [[NSVisualEffectView alloc] initWithFrame:initialRect];
    _vibrancyView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _vibrancyView.material = NSVisualEffectMaterialHUDWindow;
    _vibrancyView.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    _vibrancyView.state = NSVisualEffectStateActive;
    _vibrancyView.wantsLayer = YES;
    _vibrancyView.layer.cornerRadius = 14.0;
    _vibrancyView.layer.masksToBounds = YES;
    _vibrancyView.layer.borderWidth = 0.5;
    _vibrancyView.layer.borderColor = [[NSColor colorWithWhite:1.0 alpha:0.14] CGColor];
    _panel.contentView = _vibrancyView;

    _searchField = [[NSTextField alloc] initWithFrame:NSZeroRect];
    _searchField.bordered = NO;
    _searchField.bezeled = NO;
    _searchField.drawsBackground = NO;
    _searchField.focusRingType = NSFocusRingTypeNone;
    _searchField.font = [NSFont systemFontOfSize:19.0 weight:NSFontWeightRegular];
    _searchField.textColor = [NSColor labelColor];
    _searchField.placeholderString = @"Search Tuff...";
    _searchField.delegate = self;
    if ([_searchField.cell isKindOfClass:[NSTextFieldCell class]]) {
        NSTextFieldCell *cell = (NSTextFieldCell *)_searchField.cell;
        cell.usesSingleLineMode = YES;
        cell.scrollable = YES;
    }
    [_vibrancyView addSubview:_searchField];

    _separatorLine = [[NSBox alloc] initWithFrame:NSZeroRect];
    _separatorLine.boxType = NSBoxSeparator;
    [_vibrancyView addSubview:_separatorLine];

    _tableView = [[NSTableView alloc] initWithFrame:NSZeroRect];
    _tableView.headerView = nil;
    _tableView.backgroundColor = [NSColor clearColor];
    _tableView.rowHeight = kRowHeight;
    _tableView.intercellSpacing = NSMakeSize(0.0, 2.0);
    _tableView.selectionHighlightStyle = NSTableViewSelectionHighlightStyleRegular;
    _tableView.allowsEmptySelection = YES;
    _tableView.allowsMultipleSelection = NO;
    _tableView.dataSource = self;
    _tableView.delegate = self;
    _tableView.target = self;
    _tableView.doubleAction = @selector(handleDoubleClick:);

    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"result"];
    column.width = kPanelWidth - 16.0;
    column.resizingMask = NSTableColumnAutoresizingMask;
    [_tableView addTableColumn:column];

    _scrollView = [[NSScrollView alloc] initWithFrame:NSZeroRect];
    _scrollView.drawsBackground = NO;
    _scrollView.hasVerticalScroller = YES;
    _scrollView.autohidesScrollers = YES;
    _scrollView.borderType = NSNoBorder;
    _scrollView.documentView = _tableView;
    [_vibrancyView addSubview:_scrollView];

    _statusLabel = [NSTextField labelWithString:@"Ready"];
    _statusLabel.font = [NSFont systemFontOfSize:11.0 weight:NSFontWeightRegular];
    _statusLabel.textColor = [NSColor secondaryLabelColor];
    [_vibrancyView addSubview:_statusLabel];

    _hintLabel = [NSTextField labelWithString:@"↑↓ Navigate  ↵ Open  Esc Close"];
    _hintLabel.font = [NSFont systemFontOfSize:11.0 weight:NSFontWeightRegular];
    _hintLabel.textColor = [NSColor tertiaryLabelColor];
    _hintLabel.alignment = NSTextAlignmentRight;
    [_vibrancyView addSubview:_hintLabel];

    [self layoutForCurrentItemsRepositioning:YES];

    if (showInitially) {
        [self setPanelVisible:YES];
    }

    return self;
}

- (NSScreen *)targetScreen {
    NSPoint mouse = [NSEvent mouseLocation];
    for (NSScreen *screen in [NSScreen screens]) {
        if (NSPointInRect(mouse, screen.frame)) {
            return screen;
        }
    }
    return [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
}

- (void)layoutForCurrentItemsRepositioning:(BOOL)reposition {
    NSInteger visibleRows = MIN((NSInteger)self.items.count, kMaxVisibleRows);
    CGFloat listHeight = visibleRows > 0 ? ((CGFloat)visibleRows * (kRowHeight + 2.0) + 8.0) : 0.0;
    CGFloat totalHeight = kSearchBarHeight + listHeight + kStatusBarHeight;

    NSRect frame = self.panel.frame;
    if (reposition || frame.size.width < 1.0) {
        NSScreen *screen = [self targetScreen];
        NSRect visibleFrame = screen ? screen.visibleFrame : NSMakeRect(0.0, 0.0, 1440.0, 900.0);
        CGFloat x = floor(NSMidX(visibleFrame) - kPanelWidth * 0.5);
        CGFloat topY = floor(NSMaxY(visibleFrame) - visibleFrame.size.height * 0.20);
        frame = NSMakeRect(x, topY - totalHeight, kPanelWidth, totalHeight);
    } else {
        // Keep top edge anchored so the search input never shifts while results arrive.
        CGFloat topY = NSMaxY(frame);
        frame = NSMakeRect(frame.origin.x, topY - totalHeight, kPanelWidth, totalHeight);
    }

    [self.panel setFrame:frame display:YES];
    NSRect bounds = self.vibrancyView.bounds;

    self.searchField.frame = NSMakeRect(
        18.0,
        bounds.size.height - kSearchBarHeight + 13.0,
        bounds.size.width - 36.0,
        30.0
    );
    self.separatorLine.frame = NSMakeRect(
        12.0,
        bounds.size.height - kSearchBarHeight,
        bounds.size.width - 24.0,
        1.0
    );
    self.scrollView.frame = NSMakeRect(
        8.0,
        kStatusBarHeight,
        bounds.size.width - 16.0,
        listHeight
    );
    self.scrollView.hidden = (visibleRows == 0);
    self.statusLabel.frame = NSMakeRect(16.0, 5.0, bounds.size.width * 0.52, 16.0);
    self.hintLabel.frame = NSMakeRect(bounds.size.width * 0.52, 5.0, bounds.size.width * 0.48 - 16.0, 16.0);
}

- (void)applyItems:(NSArray<TuffPanelRowModel *> *)items status:(NSString *)status {
    self.items = items ?: @[];
    if (status) {
        self.statusLabel.stringValue = status;
    }
    [self.tableView reloadData];
    if (self.items.count > 0) {
        [self.tableView selectRowIndexes:[NSIndexSet indexSetWithIndex:0] byExtendingSelection:NO];
        [self.tableView scrollRowToVisible:0];
    }
    [self layoutForCurrentItemsRepositioning:NO];
}

- (void)applyStatus:(NSString *)status {
    if (status) {
        self.statusLabel.stringValue = status;
    }
}

- (void)setPanelVisible:(BOOL)visible notify:(BOOL)notify {
    if (visible) {
        [self layoutForCurrentItemsRepositioning:YES];
        [self.panel orderFrontRegardless];
        [self.panel makeKeyWindow];
        [self.panel makeFirstResponder:self.searchField];
        if (notify && self.callbacks.on_visibility_change) {
            self.callbacks.on_visibility_change(self.callbacks.user_data, 1);
        }
    } else {
        [self.panel orderOut:nil];
        if (notify && self.callbacks.on_visibility_change) {
            self.callbacks.on_visibility_change(self.callbacks.user_data, 0);
        }
    }
}

- (void)setPanelVisible:(BOOL)visible {
    [self setPanelVisible:visible notify:NO];
}

- (void)moveSelectionByDelta:(NSInteger)delta {
    NSInteger count = (NSInteger)self.items.count;
    if (count <= 0) {
        return;
    }
    NSInteger current = self.tableView.selectedRow;
    NSInteger next = current < 0 ? 0 : (current + delta + count) % count;
    [self.tableView selectRowIndexes:[NSIndexSet indexSetWithIndex:(NSUInteger)next] byExtendingSelection:NO];
    [self.tableView scrollRowToVisible:next];
}

- (void)executeSelectedRow {
    NSInteger row = self.tableView.selectedRow;
    if (row < 0 && self.items.count > 0) {
        row = 0;
    }
    if (row < 0 || row >= (NSInteger)self.items.count) {
        return;
    }
    TuffPanelRowModel *model = self.items[(NSUInteger)row];
    if (self.callbacks.on_execute && model.itemId.length > 0) {
        self.callbacks.on_execute(self.callbacks.user_data, model.itemId.UTF8String);
    }
}

- (void)handleDoubleClick:(id)sender {
    NSInteger row = self.tableView.clickedRow;
    if (row >= 0 && row < (NSInteger)self.items.count) {
        [self.tableView selectRowIndexes:[NSIndexSet indexSetWithIndex:(NSUInteger)row] byExtendingSelection:NO];
        [self executeSelectedRow];
    }
}

#pragma mark - NSTextFieldDelegate

- (void)controlTextDidChange:(NSNotification *)obj {
    if (self.callbacks.on_query_change) {
        NSString *text = self.searchField.stringValue ?: @"";
        self.callbacks.on_query_change(self.callbacks.user_data, text.UTF8String);
    }
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)textView doCommandBySelector:(SEL)commandSelector {
    if (commandSelector == @selector(moveUp:)) {
        [self moveSelectionByDelta:-1];
        return YES;
    }
    if (commandSelector == @selector(moveDown:)) {
        [self moveSelectionByDelta:1];
        return YES;
    }
    if (commandSelector == @selector(insertNewline:)) {
        [self executeSelectedRow];
        return YES;
    }
    if (commandSelector == @selector(cancelOperation:)) {
        [self setPanelVisible:NO];
        if (self.callbacks.on_escape) {
            self.callbacks.on_escape(self.callbacks.user_data);
        }
        return YES;
    }
    return NO;
}

#pragma mark - NSWindowDelegate

- (void)windowDidResignKey:(NSNotification *)notification {
    if (self.panel.isVisible) {
        [self setPanelVisible:NO notify:YES];
    }
}

#pragma mark - NSTableViewDataSource / NSTableViewDelegate

- (NSInteger)numberOfRowsInTableView:(NSTableView *)tableView {
    return (NSInteger)self.items.count;
}

- (NSAttributedString *)attributedTitleForModel:(TuffPanelRowModel *)model {
    NSString *title = model.title ?: @"";
    NSMutableAttributedString *attr = [[NSMutableAttributedString alloc]
        initWithString:title
            attributes:@{
                NSFontAttributeName: [NSFont systemFontOfSize:14.0 weight:NSFontWeightMedium],
                NSForegroundColorAttributeName: [NSColor labelColor],
            }];

    NSUInteger len = title.length;
    for (TuffHighlightRange *r in model.highlights) {
        if (r.location < len && r.length > 0) {
            NSUInteger clampedLen = MIN(r.length, len - r.location);
            NSRange range = NSMakeRange(r.location, clampedLen);
            [attr addAttributes:@{
                NSFontAttributeName: [NSFont systemFontOfSize:14.0 weight:NSFontWeightBold],
                NSForegroundColorAttributeName: [NSColor controlAccentColor],
            } range:range];
        }
    }
    return attr;
}

- (NSView *)tableView:(NSTableView *)tableView viewForTableColumn:(NSTableColumn *)tableColumn row:(NSInteger)row {
    if (row < 0 || row >= (NSInteger)self.items.count) {
        return nil;
    }
    TuffPanelRowModel *model = self.items[(NSUInteger)row];

    static NSString *const kCellId = @"TuffResultCell";
    NSTableCellView *cell = [tableView makeViewWithIdentifier:kCellId owner:self];
    NSTextField *titleField = nil;
    NSTextField *subtitleField = nil;
    NSTextField *badgeField = nil;

    if (!cell) {
        cell = [[NSTableCellView alloc] initWithFrame:NSMakeRect(0.0, 0.0, kPanelWidth - 20.0, kRowHeight)];
        cell.identifier = kCellId;

        titleField = [NSTextField labelWithString:@""];
        titleField.tag = 101;
        titleField.lineBreakMode = NSLineBreakByTruncatingTail;
        titleField.frame = NSMakeRect(12.0, 23.0, kPanelWidth - 150.0, 18.0);
        [cell addSubview:titleField];

        subtitleField = [NSTextField labelWithString:@""];
        subtitleField.tag = 102;
        subtitleField.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightRegular];
        subtitleField.textColor = [NSColor secondaryLabelColor];
        subtitleField.lineBreakMode = NSLineBreakByTruncatingMiddle;
        subtitleField.frame = NSMakeRect(12.0, 5.0, kPanelWidth - 150.0, 16.0);
        [cell addSubview:subtitleField];

        badgeField = [NSTextField labelWithString:@""];
        badgeField.tag = 103;
        badgeField.font = [NSFont systemFontOfSize:11.0 weight:NSFontWeightMedium];
        badgeField.textColor = [NSColor tertiaryLabelColor];
        badgeField.alignment = NSTextAlignmentRight;
        badgeField.lineBreakMode = NSLineBreakByTruncatingTail;
        badgeField.frame = NSMakeRect(kPanelWidth - 134.0, 15.0, 108.0, 16.0);
        [cell addSubview:badgeField];
    } else {
        titleField = (NSTextField *)[cell viewWithTag:101];
        subtitleField = (NSTextField *)[cell viewWithTag:102];
        badgeField = (NSTextField *)[cell viewWithTag:103];
    }

    titleField.attributedStringValue = [self attributedTitleForModel:model];
    subtitleField.stringValue = model.subtitle ?: @"";
    badgeField.stringValue = model.badge ?: @"";
    return cell;
}

@end

#pragma mark - C ABI Bridge

uint32_t tuff_panel_probe_capabilities(void) {
    uint32_t mask = 0;
    if (NSClassFromString(@"NSPanel") != Nil) {
        mask |= (1u << 0);
    }
    if (NSClassFromString(@"NSVisualEffectView") != Nil) {
        mask |= (1u << 1);
    }
    if (NSClassFromString(@"NSTextField") != Nil) {
        mask |= (1u << 2);
    }
    if (NSClassFromString(@"NSTableView") != Nil) {
        mask |= (1u << 3);
    }
    return mask;
}

void *tuff_panel_create(TuffPanelCallbacksC callbacks, int show_initially) {
    @autoreleasepool {
        TuffPanelController *controller = [[TuffPanelController alloc]
            initWithCallbacks:callbacks
                showInitially:(show_initially != 0)];
        return (void *)CFBridgingRetain(controller);
    }
}

void tuff_panel_set_items(
    void *handle,
    const TuffPanelItemC *items,
    size_t count,
    const char *status_utf8
) {
    if (!handle) {
        return;
    }
    @autoreleasepool {
        NSMutableArray<TuffPanelRowModel *> *models = [NSMutableArray arrayWithCapacity:count];
        for (size_t i = 0; i < count; ++i) {
            const TuffPanelItemC *src = &items[i];
            TuffPanelRowModel *model = [[TuffPanelRowModel alloc] init];
            model.itemId = src->id ? [NSString stringWithUTF8String:src->id] : @"";
            model.title = src->title ? [NSString stringWithUTF8String:src->title] : @"";
            model.subtitle = src->subtitle ? [NSString stringWithUTF8String:src->subtitle] : @"";
            model.badge = src->badge ? [NSString stringWithUTF8String:src->badge] : @"";

            if (src->highlights && src->highlight_count > 0) {
                NSMutableArray<TuffHighlightRange *> *ranges =
                    [NSMutableArray arrayWithCapacity:src->highlight_count];
                for (size_t h = 0; h < src->highlight_count; ++h) {
                    size_t start = src->highlights[h].start;
                    size_t end = src->highlights[h].end;
                    if (end > start) {
                        TuffHighlightRange *r = [[TuffHighlightRange alloc] init];
                        r.location = (NSUInteger)start;
                        r.length = (NSUInteger)(end - start);
                        [ranges addObject:r];
                    }
                }
                model.highlights = ranges;
            } else {
                model.highlights = @[];
            }
            [models addObject:model];
        }

        NSString *status = status_utf8 ? [NSString stringWithUTF8String:status_utf8] : nil;
        TuffPanelController *controller = (__bridge TuffPanelController *)handle;
        dispatch_async(dispatch_get_main_queue(), ^{
            [controller applyItems:models status:status];
        });
    }
}

void tuff_panel_set_status(void *handle, const char *status_utf8) {
    if (!handle || !status_utf8) {
        return;
    }
    @autoreleasepool {
        NSString *status = [NSString stringWithUTF8String:status_utf8];
        TuffPanelController *controller = (__bridge TuffPanelController *)handle;
        dispatch_async(dispatch_get_main_queue(), ^{
            [controller applyStatus:status];
        });
    }
}

void tuff_panel_set_visible(void *handle, int visible) {
    if (!handle) {
        return;
    }
    @autoreleasepool {
        TuffPanelController *controller = (__bridge TuffPanelController *)handle;
        dispatch_async(dispatch_get_main_queue(), ^{
            [controller setPanelVisible:(visible != 0)];
        });
    }
}

void tuff_panel_run(void *handle) {
    if (!handle) {
        return;
    }
    @autoreleasepool {
        [NSApp run];
    }
}

void tuff_panel_stop(void *handle) {
    if (!handle) {
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp stop:nil];
        NSEvent *wakeEvent = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                                location:NSZeroPoint
                                           modifierFlags:0
                                               timestamp:0.0
                                            windowNumber:0
                                                 context:nil
                                                 subtype:0
                                                   data1:0
                                                   data2:0];
        if (wakeEvent) {
            [NSApp postEvent:wakeEvent atStart:YES];
        }
    });
}

void tuff_panel_destroy(void *handle) {
    if (!handle) {
        return;
    }
    @autoreleasepool {
        TuffPanelController *controller = (TuffPanelController *)CFBridgingRelease(handle);
        [controller.panel orderOut:nil];
        controller.panel.delegate = nil;
    }
}
