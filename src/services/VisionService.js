export class VisionService {
    static stream = null;
    static videoEl = null;

    // Только запустить поток (для видоискателя)
    static async initStream() {
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment', width: 1280, height: 720 }
            });
            return true;
        } catch (err) {
            console.error('[Vision] Camera denied:', err);
            return false;
        }
    }

    // Подключить поток к video элементу
    static connectToVideo(videoElement) {
        if (!this.stream || !videoElement) return;
        videoElement.srcObject = this.stream;
        videoElement.play().catch(() => {});
    }

    // Захватить кадр из video элемента
    static captureFromVideo(videoElement, maxWidth = 800) {
        if (!videoElement) return null;
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, maxWidth / videoElement.videoWidth);
        canvas.width  = Math.round(videoElement.videoWidth  * scale);
        canvas.height = Math.round(videoElement.videoHeight * scale);
        canvas.getContext('2d').drawImage(videoElement, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.80).split(',')[1];
    }

    // Освободить камеру
    static release() {
        this.stream?.getTracks().forEach(t => t.stop());
        this.stream = null;
        this.videoEl = null;
    }
}
