#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface OceanSourceTextManager : RCTViewManager
@end

@implementation OceanSourceTextManager

RCT_EXPORT_MODULE(OceanSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface OceanSourceTextRunManager : RCTViewManager
@end

@implementation OceanSourceTextRunManager

RCT_EXPORT_MODULE(OceanSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
