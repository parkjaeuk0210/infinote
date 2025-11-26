/**
 * JellyZoomSlider - WebGPU-based jelly slider for zoom control
 * 100% identical to TypeGPU jelly-slider example
 * https://docs.swmansion.com/TypeGPU/examples/#example=rendering--jelly-slider
 */

import { useRef, useEffect, useCallback, useState, memo } from 'react';
import { JellyRenderer } from './webgpu/renderer';

interface JellyZoomSliderProps {
  value: number;
  onChange: (value: number) => void;
  minZoom?: number;
  maxZoom?: number;
  width?: number;
  height?: number;
  jellyColor?: [number, number, number];
  className?: string;
}

// Convert zoom value to slider value (logarithmic)
const zoomToSlider = (zoom: number, min: number, max: number): number => {
  const logMin = Math.log(min);
  const logMax = Math.log(max);
  return (Math.log(Math.max(min, Math.min(max, zoom))) - logMin) / (logMax - logMin);
};

const sliderToZoom = (slider: number, min: number, max: number): number => {
  const logMin = Math.log(min);
  const logMax = Math.log(max);
  return Math.exp(logMin + slider * (logMax - logMin));
};

// Check WebGPU support
const checkWebGPUSupport = async (): Promise<boolean> => {
  if (!navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
};

export const JellyZoomSlider = memo(({
  value,
  onChange,
  minZoom = 0.1,
  maxZoom = 5,
  width = 80,
  height = 48,
  jellyColor = [1.0, 0.45, 0.075],
  className = '',
}: JellyZoomSliderProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<JellyRenderer | null>(null);
  const [isWebGPUSupported, setIsWebGPUSupported] = useState<boolean | null>(null);
  const [isInitialized, setIsInitialized] = useState(false);
  const [displayValue, setDisplayValue] = useState(Math.round(value * 100));
  const lastValueRef = useRef(value);
  const isUserInteractingRef = useRef(false);

  // Check WebGPU support
  useEffect(() => {
    checkWebGPUSupport().then((supported) => {
      console.log('WebGPU supported:', supported);
      setIsWebGPUSupported(supported);
    });
  }, []);

  // Initialize WebGPU renderer
  useEffect(() => {
    if (isWebGPUSupported === false || !canvasRef.current) return;
    if (isWebGPUSupported === null) return; // Still checking

    const canvas = canvasRef.current;
    canvas.width = width * window.devicePixelRatio;
    canvas.height = height * window.devicePixelRatio;

    const renderer = new JellyRenderer({
      canvas,
      jellyColor,
      onValueChange: (sliderValue) => {
        const zoomValue = sliderToZoom(sliderValue, minZoom, maxZoom);
        setDisplayValue(Math.round(zoomValue * 100));

        if (isUserInteractingRef.current) {
          onChange(zoomValue);
        }
      },
    });

    rendererRef.current = renderer;

    console.log('Initializing WebGPU renderer...');
    renderer.init().then(() => {
      console.log('WebGPU renderer initialized successfully');
      // Set initial value
      const initialSliderValue = zoomToSlider(value, minZoom, maxZoom);
      renderer.setValue(initialSliderValue);
      renderer.start();
      setIsInitialized(true);
    }).catch((error) => {
      console.error('Failed to initialize WebGPU renderer:', error);
      console.error('Error stack:', error.stack);
      setIsWebGPUSupported(false);
    });

    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [isWebGPUSupported, width, height]);

  // Update jelly color
  useEffect(() => {
    if (rendererRef.current && isInitialized) {
      rendererRef.current.setJellyColor(jellyColor);
    }
  }, [jellyColor, isInitialized]);

  // Update value from external source
  useEffect(() => {
    if (rendererRef.current && isInitialized && !isUserInteractingRef.current) {
      if (Math.abs(value - lastValueRef.current) > 0.001) {
        const sliderValue = zoomToSlider(value, minZoom, maxZoom);
        rendererRef.current.setValue(sliderValue);
        lastValueRef.current = value;
      }
    }
  }, [value, minZoom, maxZoom, isInitialized]);

  // Track user interaction
  const handlePointerDown = useCallback(() => {
    isUserInteractingRef.current = true;
  }, []);

  const handlePointerUp = useCallback(() => {
    isUserInteractingRef.current = false;
    lastValueRef.current = sliderToZoom(rendererRef.current?.getValue() || 0.5, minZoom, maxZoom);
  }, [minZoom, maxZoom]);

  // Fallback for non-WebGPU browsers
  if (isWebGPUSupported === false) {
    return (
      <div className={`relative ${className}`} style={{ width, height }}>
        <div
          className="w-full h-full flex items-center justify-center rounded-xl"
          style={{
            background: 'linear-gradient(135deg, #f5f5f5 0%, #e0e0e0 100%)',
            boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
          }}
        >
          <input
            type="range"
            min={minZoom * 100}
            max={maxZoom * 100}
            value={value * 100}
            onChange={(e) => onChange(Number(e.target.value) / 100)}
            className="w-4/5"
            style={{
              accentColor: `rgb(${Math.round(jellyColor[0] * 255)}, ${Math.round(jellyColor[1] * 255)}, ${Math.round(jellyColor[2] * 255)})`,
            }}
          />
        </div>
        <div
          className="absolute bottom-3 right-4 text-lg font-mono font-bold pointer-events-none select-none"
          style={{
            color: `rgb(${Math.round(jellyColor[0] * 255)}, ${Math.round(jellyColor[1] * 255)}, ${Math.round(jellyColor[2] * 255)})`,
            textShadow: '0 2px 4px rgba(0,0,0,0.3)',
          }}
        >
          {displayValue}%
        </div>
      </div>
    );
  }

  // Always render the same canvas element to maintain ref consistency
  const isLoading = isWebGPUSupported === null || !isInitialized;

  return (
    <div className={`relative ${className}`} style={{ width, height }}>
      {/* Loading overlay */}
      {isLoading && (
        <div
          className="absolute inset-0 flex items-center justify-center rounded-xl animate-pulse z-10"
          style={{
            background: 'linear-gradient(135deg, #f5f5f5 0%, #e0e0e0 100%)',
            boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
          }}
        >
          <div className="text-gray-400 text-sm">Loading WebGPU...</div>
        </div>
      )}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        style={{
          width,
          height,
          cursor: isLoading ? 'default' : 'grab',
          touchAction: 'none',
          borderRadius: height < 100 ? '8px' : '12px',
          boxShadow: height < 100 ? '0 2px 10px rgba(0,0,0,0.2)' : '0 4px 20px rgba(0,0,0,0.15)',
          opacity: isLoading ? 0 : 1,
        }}
      />
    </div>
  );
});

JellyZoomSlider.displayName = 'JellyZoomSlider';

export default JellyZoomSlider;
