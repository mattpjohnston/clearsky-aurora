---
version: alpha
name: ClearSky Aurora
description: A dark map for comparing aurora activity, cloud cover and astronomical darkness at a chosen location.
colors:
  surface: "#101215"
  panel: "#16191d"
  line: "#34393f"
  text: "#f4f6f8"
  subtle: "#b1bac4"
  primary: "#80f1c3"
  ink: "#09271e"
  warning: "#ffca85"
  alert-bg: "#392c1b"
  aurora: "#2ee89a"
  cloud: "#83bafa"
  moon: "#d4d8e0"
typography:
  sans:
    fontFamily: Instrument Sans
  mono:
    fontFamily: Paper Mono
    fontWeight: 400
  reading:
    fontFamily: Paper Mono
    fontWeight: 500
  heading:
    fontFamily: Instrument Sans
    fontWeight: 600
    fontSize: 1.25rem
rounded:
  control: 8px
  sheet: 12px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 24px
  wide: 32px
  target: 48px
---

## Overview

ClearSky Aurora helps photographers choose where and when to look for aurora. The map shows the sky. A separate, opaque reading surface keeps the evidence legible even during a bright storm.

## Colors

Use mint for the aurora trace, the selected pin and the main action. Use blue for cloud and silver for the moon reading. Keep zero readings and clear-sky shading neutral. Pair amber with a written exception such as stale or simulated data. Leave current readings unbadged.

## Typography

Use Instrument Sans for places, controls and prose. Use Paper Mono with tabular figures, unslashed zeros and ligatures disabled for readings, coordinates and times. Reserve the widest value before data arrives. Align comparable numbers to the right and keep each unit with its value. Set units and times lighter than measurements.

## Layout

Follow Apple HIG safe areas on all edges. Inset controls by the larger of the safe area and the window margin. Keep the sky full bleed and align the header, timeline and credits to the same edges.

Use the Material Design 3 supporting pane layout. In compact and medium windows, place the forecast below the map and above the timeline. Keep the location finder visible. In expanded and larger windows, place the forecast at the upper left and the map tools at the right. Increase margins on large windows. Preserve the chosen pin and hour when switching layouts.

## Elevation & Depth

Keep grain in the atmospheric canvas beneath all map labels. Give readings and controls solid backgrounds. Separate rows with a quiet hairline. Mark the selected pin with a crisp ring.

## Components

Lead with the viewing verdict. Show the oldest sample age once and name the feed when stale. Show an unavailable measurement as a dash. Distinguish an old reading from a demo, including after a refresh fails.

Draw straight segments between consecutive aurora and cloud observations. Mark only isolated observations and the selected hour with squares. Shade darkness and distinguish clear, dark hours with neutral bands and a crisp top edge rather than green, so green on the map and chart means aurora only. Show moon illumination as a reading only. Let the slider move by keyboard as well as touch. Respect reduced motion and keep the current sample visible when playback stops.

Keep map header controls and playback neutral, with Alerts quieter than Find a place while alerts remain a waitlist. Use a single filled submit action in each form and return focus to the opener on dismissal.
