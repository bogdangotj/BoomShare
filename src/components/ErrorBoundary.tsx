import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './Icon';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Непредвиденная ошибка интерфейса.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Recovery UI is already rendered via getDerivedStateFromError.
  }

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <div className="card error-boundary-card">
          <span className="empty-page-art error-boundary-icon">
            <Icon name="error" size={40} filled />
          </span>
          <h1>Что-то пошло не так</h1>
          <p>{this.state.message}</p>
          <button type="button" className="btn btn-filled" onClick={this.handleReload}>
            <Icon name="refresh" />
            Перезагрузить
          </button>
        </div>
      </div>
    );
  }
}
