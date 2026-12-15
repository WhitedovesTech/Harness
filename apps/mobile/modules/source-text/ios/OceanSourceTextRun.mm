#import "OceanSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "OceanSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/OceanSourceTextSpec/Props.h>
#import <react/renderer/components/OceanSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface OceanSourceTextRun () <RCTOceanSourceTextRunViewProtocol>

@end

@implementation OceanSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      OceanSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const OceanSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<OceanSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<OceanSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> OceanSourceTextRunCls(void) {
  return OceanSourceTextRun.class;
}

@end
