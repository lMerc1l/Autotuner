// Hands raw microphone samples to the page in blocks of 1024.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.fill = 0;
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.block[this.fill++] = channel[i];
        if (this.fill === this.block.length) {
          this.port.postMessage(this.block);
          this.fill = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('recorder', Recorder);
