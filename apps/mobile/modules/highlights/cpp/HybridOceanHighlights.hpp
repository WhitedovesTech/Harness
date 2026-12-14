#pragma once

#include "HybridOceanHighlightsSpec.hpp"

namespace margelo::nitro::oceanhighlights {

class HybridOceanHighlights : public HybridOceanHighlightsSpec {
public:
  HybridOceanHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::oceanhighlights
