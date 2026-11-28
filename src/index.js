export default {
  async fetch(request) {
    return new Response("AI Agency Chatbot is online!", {
      headers: {
        "Content-Type": "text/plain"
      }
    });
  }
};
