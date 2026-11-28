import { fileURLToPath } from 'node:url';
import swaggerUi from 'swagger-ui-express';

const specificationDirectory = fileURLToPath(new URL('../../docs/', import.meta.url));

export function mountSwagger(app) {
  app.get('/openapi.yaml', (req, res) => {
    res.type('application/yaml').sendFile('openapi.yaml', { root: specificationDirectory });
  });
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(null, {
    customSiteTitle: 'Learning Language API',
    swaggerOptions: {
      url: '/openapi.yaml',
      docExpansion: 'none',
    },
  }));
}
