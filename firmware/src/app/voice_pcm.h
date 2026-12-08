#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* 16kHz mono int16 PCM for TTS playback */
extern const int16_t kVoicePcm[];
extern const unsigned int kVoicePcmSamples;

#ifdef __cplusplus
}
#endif
