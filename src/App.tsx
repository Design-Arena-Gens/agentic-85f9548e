import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Webcam from 'react-webcam';
import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  FileText,
  Loader2,
  Mic,
  ScanFace,
  UploadCloud,
  Volume2,
} from 'lucide-react';
import { GlobalWorkerOptions, getDocument, version as pdfjsVersion } from 'pdfjs-dist';

GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsVersion}/pdf.worker.min.js`;

type ResumeStatus = 'idle' | 'loading' | 'ready' | 'error';
type VisionStatus = 'loading' | 'ready' | 'error';
type EyeContactStatus = 'ok' | 'alert';
type PostureStatus = 'optimal' | 'low';
type VoiceStatus = 'idle' | 'listening' | 'thinking' | 'speaking';

type ConversationMessage = {
  sender: 'user' | 'ai';
  text: string;
  timestamp: number;
};

const skillKeywords = ['React', 'Python', 'System Design'];

const formatTimestamp = (timestamp: number) =>
  new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(timestamp);

const analyzeSkillGaps = (text: string) => {
  const normalized = text.toLowerCase();
  const missing = skillKeywords.filter((keyword) => !normalized.includes(keyword.toLowerCase()));
  if (missing.length === 0) {
    return {
      status: 'complete',
      message: 'All core competencies detected. Proceed to technical rounds.',
    };
  }

  if (missing.includes('System Design') || missing.length > 0) {
    return {
      status: 'critical',
      message: 'CRITICAL GAP: System Design missing.',
    };
  }

  return {
    status: 'warning',
    message: `Potential skill gaps detected: ${missing.join(', ')}`,
  };
};

const App = () => {
  const [resumeStatus, setResumeStatus] = useState<ResumeStatus>('idle');
  const [resumeName, setResumeName] = useState<string>('');
  const [resumePreview, setResumePreview] = useState<string>('');
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [skillGap, setSkillGap] = useState<{ status: string; message: string } | null>(null);

  const webcamRef = useRef<Webcam>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visionStatus, setVisionStatus] = useState<VisionStatus>('loading');
  const [eyeContactStatus, setEyeContactStatus] = useState<EyeContactStatus>('ok');
  const [postureStatus, setPostureStatus] = useState<PostureStatus>('optimal');
  const [visionHint, setVisionHint] = useState<string>('Initializing vision subsystems...');
  const [visionError, setVisionError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const visionBootRef = useRef(false);

  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('idle');
  const [conversation, setConversation] = useState<ConversationMessage[]>([]);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const responseTimeoutRef = useRef<number | null>(null);
  const [speechSupported, setSpeechSupported] = useState(true);

  useEffect(() => {
    const supported =
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

    setSpeechSupported(supported);
  }, []);

  const resetResume = () => {
    setResumeStatus('idle');
    setResumeName('');
    setResumePreview('');
    setResumeError(null);
    setSkillGap(null);
  };

  const extractPdfText = useCallback(async (file: File) => {
    const documentInit = { data: await file.arrayBuffer() };
    const pdf = await getDocument(documentInit).promise;
    let aggregatedText = '';

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item) => (typeof (item as any).str === 'string' ? (item as any).str : ''))
        .join(' ');
      aggregatedText += `${pageText}\n`;
    }

    return aggregatedText.trim();
  }, []);

  const handleResumeInput = useCallback(
    async (file: File | null) => {
      if (!file) return;

      if (file.type !== 'application/pdf') {
        setResumeError('Unsupported format. Upload a PDF resume.');
        setResumeStatus('error');
        return;
      }

      setResumeStatus('loading');
      setResumeName(file.name);
      setResumeError(null);

      try {
        const text = await extractPdfText(file);
        if (!text) {
          throw new Error('Unable to read PDF contents.');
        }

        setResumePreview(text.slice(0, 500));
        const analysis = analyzeSkillGaps(text);
        setSkillGap(analysis);
        setResumeStatus('ready');
      } catch (error) {
        console.error('Resume audit failed', error);
        setResumeError('Could not analyze PDF. Try a different file.');
        setResumeStatus('error');
      }
    },
    [extractPdfText],
  );

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLLabelElement>) => {
      event.preventDefault();
      const file = event.dataTransfer.files?.[0];
      void handleResumeInput(file ?? null);
    },
    [handleResumeInput],
  );

  const handleFileSelection = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0] ?? null;
      void handleResumeInput(file);
      event.target.value = '';
    },
    [handleResumeInput],
  );

  useEffect(() => {
    if (!cameraReady || visionBootRef.current) {
      return;
    }

    let active = true;
    let poseInstance: any | null = null;
    let faceInstance: any | null = null;
    let cameraController: any | null = null;

    const bootVision = async () => {
      setVisionStatus('loading');
      setVisionHint('Downloading MediaPipe models...');
      visionBootRef.current = true;

      try {
        const [poseModule, drawingUtils, faceModule, cameraUtils] = await Promise.all([
          import('@mediapipe/pose'),
          import('@mediapipe/drawing_utils'),
          import('@mediapipe/face_detection'),
          import('@mediapipe/camera_utils'),
        ]);
        const { Pose: PoseClass, POSE_CONNECTIONS } = poseModule;
        const { FaceDetection } = faceModule;
        const { Camera } = cameraUtils;

        if (!active) {
          return;
        }

        const videoElement = webcamRef.current?.video as HTMLVideoElement | undefined;
        const canvasElement = canvasRef.current;
        const canvasCtx = canvasElement?.getContext('2d');

        if (!videoElement || !canvasElement || !canvasCtx) {
          throw new Error('Camera stream unavailable.');
        }

        const locatePoseFile = (file: string) => `https://cdn.jsdelivr.net/npm/@mediapipe/pose/${file}`;
        const locateFaceFile = (file: string) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_detection/${file}`;

        poseInstance = new PoseClass({ locateFile: locatePoseFile });
        poseInstance.setOptions({
          modelComplexity: 1,
          smoothLandmarks: true,
          enableSegmentation: false,
          minDetectionConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });

        faceInstance = new FaceDetection({ locateFile: locateFaceFile });
        faceInstance.setOptions({
          model: 'short',
          minDetectionConfidence: 0.5,
        });

        const { drawConnectors, drawLandmarks } = drawingUtils;

        const evaluateLandmarks = (landmarks: Array<{ x: number; y: number }> | undefined) => {
          if (!landmarks || landmarks.length === 0) {
            setEyeContactStatus('alert');
            setPostureStatus('low');
            return;
          }

          const nose = landmarks[0];
          const leftShoulder = landmarks[11];
          const rightShoulder = landmarks[12];

          if (nose) {
            if (nose.x < 0.4 || nose.x > 0.6) {
              setEyeContactStatus('alert');
            } else {
              setEyeContactStatus('ok');
            }
          }

          if (nose && leftShoulder && rightShoulder) {
            const verticalGap = (leftShoulder.y + rightShoulder.y) / 2 - nose.y;
            if (verticalGap < 0.08) {
              setPostureStatus('low');
            } else {
              setPostureStatus('optimal');
            }
          }
        };

        poseInstance.onResults((results: any) => {
          if (!active || !canvasElement || !canvasCtx) {
            return;
          }

          canvasElement.width = videoElement.videoWidth;
          canvasElement.height = videoElement.videoHeight;

          canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);

          if (results.poseLandmarks) {
            drawConnectors(canvasCtx, results.poseLandmarks, POSE_CONNECTIONS, {
              color: '#8b5cf6',
              lineWidth: 4,
            });
            drawLandmarks(canvasCtx, results.poseLandmarks, {
              color: '#10b981',
              fillColor: '#10b981',
              lineWidth: 1,
              radius: 2.5,
            });
            evaluateLandmarks(results.poseLandmarks);
          }
        });

        faceInstance.onResults((results: any) => {
          if (!active) {
            return;
          }
          if (!results.detections || results.detections.length === 0) {
            setEyeContactStatus('alert');
          }
        });

        cameraController = new Camera(videoElement, {
          onFrame: async () => {
            if (!poseInstance || !faceInstance) {
              return;
            }

            await Promise.all([
              poseInstance.send({ image: videoElement }),
              faceInstance.send({ image: videoElement }),
            ]);
          },
          width: 640,
          height: 480,
        });

        setVisionHint('Calibrating posture and gaze...');
        await cameraController.start();

        if (!active) {
          return;
        }

        setVisionStatus('ready');
        setVisionHint('Vision systems online.');
      } catch (error) {
        console.error('Vision boot failure', error);
        if (active) {
          setVisionStatus('error');
          setVisionError((error as Error).message);
        }
      }
    };

    void bootVision();

    return () => {
      active = false;
      setVisionStatus('loading');
      setVisionHint('Shutting down vision systems...');
      poseInstance?.close?.();
      faceInstance?.close?.();
      cameraController?.stop?.();
    };
  }, [cameraReady]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      if (responseTimeoutRef.current) {
        window.clearTimeout(responseTimeoutRef.current);
      }
    };
  }, []);

  const startInterview = () => {
    if (!speechSupported) {
      return;
    }

    if (voiceStatus === 'listening') {
      recognitionRef.current?.stop();
      return;
    }

    const SpeechRecognitionClass =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognitionClass) {
      setSpeechSupported(false);
      return;
    }

    const recognition: SpeechRecognition = new SpeechRecognitionClass();
    recognitionRef.current = recognition;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = 'en-US';

    recognition.onstart = () => {
      setVoiceStatus('listening');
    };

    recognition.onerror = () => {
      setVoiceStatus('idle');
    };

    recognition.onend = () => {
      setVoiceStatus((prev) => (prev === 'thinking' || prev === 'speaking' ? prev : 'idle'));
    };

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      const transcript = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join(' ')
        .trim();

      if (transcript.length === 0) {
        setVoiceStatus('idle');
        return;
      }

      setConversation((prev) => [
        ...prev,
        { sender: 'user', text: transcript, timestamp: Date.now() },
      ]);

      setVoiceStatus('thinking');

      responseTimeoutRef.current = window.setTimeout(() => {
        const response =
          'Thank you. I noticed a potential gap around System Design. Could you share an experience where you architected a complex system?';
        speakResponse(response);
      }, 2000);
    };

    recognition.start();
  };

  const speakResponse = (message: string) => {
    if (!('speechSynthesis' in window)) {
      setVoiceStatus('idle');
      setConversation((prev) => [...prev, { sender: 'ai', text: message, timestamp: Date.now() }]);
      return;
    }

    const utterance = new SpeechSynthesisUtterance(message);
    const voices = window.speechSynthesis.getVoices();
    const preferredVoice =
      voices.find((voice) => voice.lang.startsWith('en') && voice.name.includes('Male')) ||
      voices.find((voice) => voice.lang.startsWith('en')) ||
      null;

    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }

    utterance.onstart = () => {
      setVoiceStatus('speaking');
      setConversation((prev) => [
        ...prev,
        { sender: 'ai', text: message, timestamp: Date.now() },
      ]);
    };

    utterance.onend = () => {
      setVoiceStatus('idle');
    };

    window.speechSynthesis.speak(utterance);
  };

  const visionAlerts = useMemo(() => {
    const alerts: Array<{ type: 'alert' | 'success'; message: string }> = [];

    if (eyeContactStatus === 'alert') {
      alerts.push({ type: 'alert', message: '⚠️ MAINTAIN EYE CONTACT' });
    } else {
      alerts.push({ type: 'success', message: '✅ EYE CONTACT: LOCKED' });
    }

    if (postureStatus === 'low') {
      alerts.push({ type: 'alert', message: '⚠️ POSTURE: LOW CONFIDENCE' });
    } else {
      alerts.push({ type: 'success', message: '✅ POSTURE: OPTIMAL' });
    }

    return alerts;
  }, [eyeContactStatus, postureStatus]);

  const isVoiceButtonDisabled =
    !speechSupported || voiceStatus === 'thinking' || voiceStatus === 'speaking';

  return (
    <div className="relative min-h-screen overflow-hidden bg-[radial-gradient(circle_at_top,_rgba(139,92,246,0.12),_transparent_55%)]">
      <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] opacity-10 mix-blend-screen pointer-events-none" />
      <div className="relative mx-auto flex min-h-screen max-w-7xl flex-col gap-10 px-6 py-12">
        <header className="flex flex-col items-start justify-between gap-6 rounded-3xl border border-white/10 bg-surface/70 p-8 shadow-glow backdrop-blur-md md:flex-row md:items-center">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/20 bg-white/5 text-sm font-semibold uppercase tracking-widest text-white/70">
              PW
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.3em] text-white/40">Physics Wallah</p>
              <h1 className="text-3xl font-semibold text-white">
                MockMate <span className="text-primary">RIFT</span> Hub
              </h1>
              <p className="text-sm text-white/60">
                Autonomous interview intelligence for the RIFT Hackathon.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-full border border-primary/40 bg-primary/20 px-5 py-2 text-sm font-medium text-primary shadow-glow">
            <span className="inline-flex h-2.5 w-2.5 animate-ping rounded-full bg-primary/80" />
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-primary" />
            RIFT SYSTEM: ONLINE
          </div>
        </header>

        <main className="grid flex-1 gap-8 lg:grid-cols-[1.1fr_1fr]">
          <section className="space-y-8">
            <div className="rounded-3xl border border-white/10 bg-surface/70 p-8 shadow-glow backdrop-blur-lg">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-primary/50 bg-primary/20 text-primary">
                  <FileText className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold text-white">Intelligent Resume Audit</h2>
                  <p className="text-sm text-white/60">
                    Drag &amp; drop your resume to unlock actionable guidance.
                  </p>
                </div>
              </div>

              <div className="mt-6">
                <label
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={handleDrop}
                  className="group flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-white/20 bg-black/30 px-6 py-10 text-center transition hover:border-primary/60 hover:bg-black/40"
                >
                  <UploadCloud className="h-10 w-10 text-primary/70 transition group-hover:scale-105" />
                  <p className="mt-4 text-lg font-medium text-white">
                    Drop your PDF resume or click to browse
                  </p>
                  <p className="text-sm text-white/50">We’ll extract and analyze on-device.</p>
                  <input
                    type="file"
                    accept="application/pdf"
                    onChange={handleFileSelection}
                    className="hidden"
                  />
                </label>

                <div className="mt-6 min-h-[180px] rounded-2xl border border-white/10 bg-black/40 p-6">
                  {resumeStatus === 'idle' && (
                    <p className="text-sm text-white/50">
                      Awaiting upload. Only PDF resumes are supported for analysis.
                    </p>
                  )}
                  {resumeStatus === 'loading' && (
                    <div className="flex items-center gap-3 text-primary">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <p className="text-sm font-medium">Scanning document for signal...</p>
                    </div>
                  )}
                  {resumeStatus === 'error' && (
                    <div className="flex items-center gap-3 text-secondary">
                      <AlertTriangle className="h-5 w-5" />
                      <p className="text-sm font-medium">{resumeError}</p>
                    </div>
                  )}
                  {resumeStatus === 'ready' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/5 px-4 py-3">
                        <div>
                          <p className="text-sm font-semibold text-white">{resumeName}</p>
                          <p className="text-xs text-white/50">
                            Signal Strength:&nbsp;
                            {skillGap?.status === 'critical'
                              ? 'Needs improvement'
                              : 'Optimized'}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="rounded-full border border-white/10 bg-white/10 px-4 py-1 text-xs uppercase tracking-widest text-white/80 transition hover:border-primary/60 hover:bg-primary/20"
                          onClick={resetResume}
                        >
                          Reset
                        </button>
                      </div>

                      {skillGap && (
                        <div
                          className={`flex items-center gap-3 rounded-xl border px-4 py-3 ${
                            skillGap.status === 'critical'
                              ? 'border-secondary/50 bg-secondary/10 text-secondary'
                              : 'border-primary/50 bg-primary/10 text-primary'
                          }`}
                        >
                          {skillGap.status === 'critical' ? (
                            <AlertTriangle className="h-5 w-5" />
                          ) : (
                            <CheckCircle2 className="h-5 w-5" />
                          )}
                          <p className="text-sm font-medium">{skillGap.message}</p>
                        </div>
                      )}

                      <div className="rounded-xl border border-white/10 bg-black/40 p-4">
                        <p className="text-xs font-semibold uppercase tracking-[0.3em] text-white/40">
                          Extracted Insight
                        </p>
                        <p className="mt-2 text-sm text-white/70">
                          {resumePreview} {resumePreview.length === 500 ? '…' : ''}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-3xl border border-white/10 bg-surface/70 p-8 shadow-glow backdrop-blur-lg">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-primary/50 bg-primary/20 text-primary">
                  <ScanFace className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold text-white">Biometric Vision Proctor</h2>
                  <p className="text-sm text-white/60">
                    Real-time posture &amp; gaze tracking to maintain focus fidelity.
                  </p>
                </div>
              </div>

              <div className="relative mt-6 overflow-hidden rounded-2xl border border-white/10 bg-black/40">
                <div className="relative aspect-video w-full">
                  <Webcam
                    ref={webcamRef}
                    className="h-full w-full rounded-2xl object-cover"
                    mirrored
                    onUserMedia={() => setCameraReady(true)}
                    audio={false}
                    videoConstraints={{ width: 1280, height: 720, facingMode: 'user' }}
                  />
                  <canvas
                    ref={canvasRef}
                    className="absolute inset-0 h-full w-full rounded-2xl"
                  />
                  {(visionStatus === 'loading' || visionStatus === 'error') && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-2xl bg-black/60 backdrop-blur-md">
                      {visionStatus === 'loading' ? (
                        <>
                          <Loader2 className="h-8 w-8 animate-spin text-primary" />
                          <p className="text-sm font-medium text-white/70">{visionHint}</p>
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="h-8 w-8 text-secondary" />
                          <p className="text-sm font-medium text-secondary">{visionError}</p>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="grid gap-3 bg-black/60 p-4 backdrop-blur-md sm:grid-cols-2">
                  {visionAlerts.map((alert, index) => (
                    <div
                      key={index}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold tracking-[0.2em] uppercase ${
                        alert.type === 'alert'
                          ? 'border-secondary/40 bg-secondary/10 text-secondary'
                          : 'border-primary/40 bg-primary/10 text-primary'
                      }`}
                    >
                      {alert.message}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="flex h-full flex-col rounded-3xl border border-white/10 bg-surface/70 p-8 shadow-glow backdrop-blur-lg">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-primary/50 bg-primary/20 text-primary">
                <BrainCircuit className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-xl font-semibold text-white">Voice-to-Voice Interview Loop</h2>
                <p className="text-sm text-white/60">
                  Conduct adaptive mock interviews with live speech recognition.
                </p>
              </div>
            </div>

            <div className="mt-6 flex-1 overflow-hidden rounded-2xl border border-white/10 bg-black/40">
              <div className="flex h-full flex-col">
                <div className="flex items-center justify-between border-b border-white/5 px-6 py-4 text-xs uppercase tracking-[0.3em] text-white/50">
                  <span>Conversation Log</span>
                  <span className="flex items-center gap-2">
                    {voiceStatus === 'listening' && (
                      <>
                        <Mic className="h-4 w-4 text-secondary" />
                        Listening...
                      </>
                    )}
                    {voiceStatus === 'thinking' && (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin text-primary" />
                        Thinking...
                      </>
                    )}
                    {voiceStatus === 'speaking' && (
                      <>
                        <Volume2 className="h-4 w-4 text-primary" />
                        Speaking...
                      </>
                    )}
                    {voiceStatus === 'idle' && 'Idle'}
                  </span>
                </div>
                <div className="flex-1 space-y-4 overflow-y-auto px-6 py-6">
                  {conversation.length === 0 && (
                    <p className="text-sm text-white/50">
                      Tap start to begin a mock interview. Your microphone stays on-device.
                    </p>
                  )}
                  {conversation.map((message) => (
                    <div
                      key={`${message.timestamp}-${message.sender}`}
                      className={`flex ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[80%] rounded-2xl border px-4 py-3 text-sm shadow-glow ${
                          message.sender === 'user'
                            ? 'border-primary/40 bg-primary/20 text-primary'
                            : 'border-white/10 bg-white/5 text-white/80'
                        }`}
                      >
                        <p className="text-xs uppercase tracking-[0.2em] text-white/40">
                          {message.sender === 'user' ? 'Candidate' : 'MockMate AI'}
                        </p>
                        <p className="mt-1 leading-relaxed">{message.text}</p>
                        <p className="mt-2 text-[10px] uppercase tracking-[0.3em] text-white/30">
                          {formatTimestamp(message.timestamp)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="border-t border-white/10 bg-black/60 p-6 backdrop-blur-lg">
                  <button
                    type="button"
                    className="flex w-full items-center justify-center gap-3 rounded-full border border-primary/40 bg-primary/20 px-6 py-3 text-sm font-semibold uppercase tracking-[0.3em] text-primary transition hover:border-primary hover:bg-primary/30"
                    onClick={startInterview}
                    disabled={isVoiceButtonDisabled}
                  >
                    <Mic className="h-5 w-5" />
                    {!speechSupported
                      ? 'Speech Interfaces Unavailable'
                      : voiceStatus === 'listening'
                        ? 'Stop Listening'
                        : 'Start Interview'}
                  </button>
                  <p className="mt-3 text-center text-xs text-white/40">
                    Loop: Listening → Understanding → Speaking. Speech data never leaves your
                    browser.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
};

export default App;
