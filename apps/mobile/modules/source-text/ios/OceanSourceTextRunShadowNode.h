#pragma once

#include <react/renderer/components/OceanSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/OceanSourceTextSpec/Props.h>
#include <react/renderer/components/OceanSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char OceanSourceTextRunComponentName[];

using OceanSourceTextRunShadowNode =
    ConcreteViewShadowNode<OceanSourceTextRunComponentName, OceanSourceTextRunProps,
                           OceanSourceTextRunEventEmitter, OceanSourceTextRunState>;
} // namespace facebook::react
