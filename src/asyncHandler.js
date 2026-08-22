// Express 4 does not forward rejected promises to the error handler.
module.exports = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};
